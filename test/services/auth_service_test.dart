import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:fake_cloud_firestore/fake_cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_auth_mocks/firebase_auth_mocks.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:league_hub/core/constants.dart';
import 'package:league_hub/core/portal_configuration.dart';
import 'package:league_hub/models/app_user.dart';
import 'package:league_hub/models/hub.dart';
import 'package:league_hub/models/invitation.dart';
import 'package:league_hub/models/league.dart';
import 'package:league_hub/models/organization.dart';
import 'package:league_hub/services/auth_service.dart';
import 'package:league_hub/services/firestore_service.dart';

void main() {
  late MockFirebaseAuth mockAuth;
  late FakeFirebaseFirestore fakeFirestore;
  late AuthService auth;
  late FirestoreService firestore;

  setUp(() {
    mockAuth = MockFirebaseAuth();
    fakeFirestore = FakeFirebaseFirestore();
    auth = AuthService(auth: mockAuth, firestore: fakeFirestore);
    firestore = FirestoreService(firestore: fakeFirestore);
  });

  // ---------------------------------------------------------------------------
  // createAccount
  // ---------------------------------------------------------------------------

  group('createAccount', () {
    test('creates a Firebase Auth user', () async {
      final credential = await auth.createAccount(
        'alice@example.com',
        'password123',
        'Alice',
      );

      expect(credential.user, isNotNull);
      expect(credential.user!.email, 'alice@example.com');
    });

    test('created user has displayName set', () async {
      final credential = await auth.createAccount(
        'bob@example.com',
        'password123',
        'Bob Smith',
      );
      expect(credential.user!.displayName, 'Bob Smith');
    });
  });

  // ---------------------------------------------------------------------------
  // signInWithEmail
  // ---------------------------------------------------------------------------

  group('signInWithEmail', () {
    setUp(() async {
      await auth.createAccount('carol@example.com', 'password123', 'Carol');
      await auth.signOut();
    });

    test('signInWithEmail does not create user doc if not exists', () async {
      final credential =
          await auth.signInWithEmail('carol@example.com', 'password123');
      final uid = credential.user!.uid;

      final appUser = await firestore.getUser(uid);
      expect(appUser, isNull);
    });

    test('signInWithEmail does NOT overwrite existing user doc', () async {
      final credential =
          await auth.signInWithEmail('carol@example.com', 'password123');
      final uid = credential.user!.uid;

      await _seedUserDoc(
        fakeFirestore,
        uid: uid,
        email: 'carol@example.com',
        displayName: 'Carol Updated',
      );

      await auth.signOut();
      await auth.signInWithEmail('carol@example.com', 'password123');

      final appUser = await firestore.getUser(uid);
      expect(appUser!.displayName, 'Carol Updated');
    });
  });

  // ---------------------------------------------------------------------------
  // signOut
  // ---------------------------------------------------------------------------

  group('signOut', () {
    test('signOut calls Firebase signOut', () async {
      await auth.createAccount('dave@example.com', 'password123', 'Dave');
      expect(auth.currentUser, isNotNull);

      await auth.signOut();
      expect(auth.currentUser, isNull);
    });
  });

  // ---------------------------------------------------------------------------
  // createAccountFromInvite
  // ---------------------------------------------------------------------------

  group('branded portal membership', () {
    const portal = PortalConfiguration(
      brand: PortalBrand.hsl,
      configuredOrganizationId: 'silent-ice-hsl',
    );

    test('wrong portal invite is denied before creating the user', () async {
      final portalAuth = AuthService(
        auth: mockAuth,
        firestore: fakeFirestore,
        portal: portal,
      );
      final invitation = Invitation(
        id: 'fsl-invitation',
        orgId: 'silent-ice-fsl',
        email: 'member@example.com',
        role: 'staff',
        hubIds: [],
        teamIds: [],
        invitedBy: 'admin',
        invitedByName: 'Admin',
        createdAt: DateTime.utc(2026),
        status: InvitationStatus.pending,
        token: 'invite-token',
      );

      await expectLater(
        portalAuth.createAccountFromInvite(
          invitation.email,
          'password123',
          'Member',
          invitation,
        ),
        throwsA(isA<PortalInvitationException>()),
      );
      expect(portalAuth.currentUser, isNull);
      expect((await fakeFirestore.collection('users').get()).docs, isEmpty);
    });

    test(
        'rejects password-only or wrong-portal tokens even with active profiles',
        () async {
      for (final claims in <Map<String, String>>[
        {},
        {'portalOrgId': 'silent-ice-fsl', 'portalProfileId': _hslProfileId},
        {'portalOrgId': 'silent-ice-hsl', 'portalProfileId': 'canonical-uid'},
      ]) {
        final portalAuth = AuthService(
          auth: MockFirebaseAuth(
            signedIn: true,
            mockUser: MockUser(
              uid: 'canonical-uid',
              email: _memberEmail,
              customClaim: claims,
            ),
          ),
          firestore: fakeFirestore,
          portal: portal,
        );
        await _seedPortalProfile(fakeFirestore);
        await _seedUserDoc(
          fakeFirestore,
          uid: 'canonical-uid',
          email: _memberEmail,
          displayName: 'Legacy Member',
        );
        await fakeFirestore.collection('users').doc('canonical-uid').update({
          'orgId': 'silent-ice-hsl',
        });
        expect(await portalAuth.getCurrentAppUser(), isNull);
        expect(await portalAuth.watchPortalAppUser().first, isNull);
      }
    });

    test('watches only the bound active profile and clears it on revocation',
        () async {
      final scopedAuth = _ScopedMockAuth(signedIn: true, scoped: true);
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
      );
      await _seedPortalProfile(fakeFirestore);
      final profile = fakeFirestore.collection('users').doc(_hslProfileId);
      expect((await portalAuth.getCurrentAppUser())?.id, _hslProfileId);
      final stream = StreamIterator(
        portalAuth.watchPortalAppUser().skipWhile((user) => user == null),
      );
      addTearDown(stream.cancel);
      expect(await stream.moveNext(), isTrue);
      expect(stream.current?.portalIdentityUid, _canonicalUid);

      await profile.update({'isActive': false});
      expect(await stream.moveNext(), isTrue);
      expect(stream.current, isNull);
      expect(await portalAuth.getCurrentAppUser(), isNull);

      await profile
          .update({'isActive': true, 'portalIdentityUid': 'other-uid'});
      expect(await portalAuth.getCurrentAppUser(), isNull);
      await profile.update(
          {'portalIdentityUid': _canonicalUid, 'role': 'platformOwner'});
      expect(await portalAuth.getCurrentAppUser(), isNull);
    });

    test('only retains cached data after verification for the same session',
        () async {
      await _seedPortalProfile(fakeFirestore);
      final document = fakeFirestore.collection('users').doc(_hslProfileId);
      final cached = await document.get(const GetOptions(source: Source.cache));
      final server =
          await document.get(const GetOptions(source: Source.server));
      final snapshots =
          StreamController<DocumentSnapshot<Map<String, dynamic>>>();
      final portalAuth = AuthService(
        auth: _ScopedMockAuth(signedIn: true, scoped: true),
        firestore: _ProfileStreamFirestore(snapshots.stream),
        portal: portal,
      );
      final seen = <AppUser?>[];
      final subscription = portalAuth.watchPortalAppUser().listen(seen.add);
      addTearDown(() async {
        await subscription.cancel();
        unawaited(snapshots.close());
      });

      snapshots.add(cached);
      await Future<void>.delayed(Duration.zero);
      expect(seen, isNotEmpty);
      expect(seen, everyElement(isNull));
      snapshots.add(server);
      await Future<void>.delayed(Duration.zero);
      expect(seen.last?.id, _hslProfileId);
      snapshots.add(cached);
      await Future<void>.delayed(Duration.zero);
      expect(seen.last?.id, _hslProfileId);
    });

    test('push-token writes do not reload the authorized portal profile',
        () async {
      await _seedPortalProfile(fakeFirestore);
      final profile = fakeFirestore.collection('users').doc(_hslProfileId);
      final portalAuth = AuthService(
        auth: _ScopedMockAuth(signedIn: true, scoped: true),
        firestore: fakeFirestore,
        portal: portal,
      );
      final seen = <AppUser?>[];
      final ready = Completer<void>();
      final subscription = portalAuth.watchPortalAppUser().listen((user) {
        seen.add(user);
        if (user != null && !ready.isCompleted) ready.complete();
      });
      addTearDown(subscription.cancel);
      await ready.future;
      seen.clear();

      await profile.update({
        'fcmTokens': FieldValue.arrayUnion(['device'])
      });
      await profile.update({
        'fcmTokens': FieldValue.arrayRemove(['device'])
      });
      await Future<void>.delayed(Duration.zero);
      expect(seen, isEmpty);

      for (final role in [
        UserRole.managerAdmin,
        UserRole.staff,
        UserRole.superAdmin
      ]) {
        await profile.update({
          'role': role.name,
          'hubIds': ['assigned-hub']
        });
        await Future<void>.delayed(Duration.zero);
        expect(seen.removeLast()?.role, role);
      }
      expect(seen, isEmpty);

      await profile.update({'role': UserRole.platformOwner.name});
      await Future<void>.delayed(Duration.zero);
      expect(seen, [null]);
      await profile.update({'role': UserRole.superAdmin.name});
      await Future<void>.delayed(Duration.zero);
      expect(seen.last?.role, UserRole.superAdmin);
    });

    test('sign-out emits an update for an already unscoped identity', () async {
      final portalAuth = AuthService(
        auth: _ScopedMockAuth(signedIn: true),
        firestore: fakeFirestore,
        portal: portal,
      );
      final seen = <({AppUser? profile, bool hasIdentity})>[];
      final subscription = portalAuth.watchPortalAppUser().listen((user) {
        seen.add((profile: user, hasIdentity: portalAuth.currentUser != null));
      });
      addTearDown(subscription.cancel);
      await Future<void>.delayed(Duration.zero);
      expect(seen, isNotEmpty);
      expect(seen, everyElement((profile: null, hasIdentity: true)));

      await portalAuth.signOut();
      await Future<void>.delayed(Duration.zero);
      expect(seen.last, (profile: null, hasIdentity: false));
    });

    test('password sign-in scopes the same Firebase UID', () async {
      final scopedAuth = _ScopedMockAuth();
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (name, data) async {
          expect(name, 'openPortalSession');
          expect(data, {'orgId': 'silent-ice-hsl'});
          expect(scopedAuth.currentUser?.uid, _canonicalUid);
          expect((await scopedAuth.currentUser!.getIdTokenResult()).claims,
              isEmpty);
          return {'customToken': 'scoped-token'};
        },
      );
      final credential =
          await portalAuth.signInWithEmail(_memberEmail, 'password123');
      expect(credential.user?.uid, _canonicalUid);
      expect(scopedAuth.customTokenSignIns, 1);
    });

    test('discard a callable response after sign-out begins', () async {
      final scopedAuth = _ScopedMockAuth();
      final callableStarted = Completer<void>();
      final callableResponse = Completer<Object?>();
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (_, __) {
          callableStarted.complete();
          return callableResponse.future;
        },
      );
      final signingIn = portalAuth.signInWithEmail(_memberEmail, 'password123');
      final rejected =
          expectLater(signingIn, throwsA(isA<PortalSessionException>()));
      await callableStarted.future;
      final signedOut = portalAuth.signOut();
      callableResponse.complete({'customToken': 'stale-scoped-token'});
      await rejected;
      await signedOut;
      expect(scopedAuth.customTokenSignIns, 0);
      expect(scopedAuth.currentUser, isNull);
    });

    test(
        'redeems an invitation using the existing identity without profile writes',
        () async {
      final scopedAuth = _ScopedMockAuth();
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (name, data) async {
          expect(name, 'acceptPortalMembership');
          expect(scopedAuth.currentUser?.uid, _canonicalUid);
          expect(data, {
            'orgId': 'silent-ice-hsl',
            'invitationId': 'hsl-invitation',
            'token': 'exact-invite-token',
          });
          return {'customToken': 'scoped-token'};
        },
      );
      await portalAuth.acceptPortalInvitation(
        Invitation(
          id: 'hsl-invitation',
          orgId: 'silent-ice-hsl',
          email: _memberEmail,
          role: 'staff',
          hubIds: [],
          teamIds: [],
          invitedBy: 'admin',
          invitedByName: 'Admin',
          createdAt: DateTime.utc(2026),
          status: InvitationStatus.pending,
          token: 'exact-invite-token',
        ),
        password: 'password123',
        useExistingAccount: true,
      );

      expect(scopedAuth.passwordSignIns, 1);
      expect(scopedAuth.customTokenSignIns, 1);
      expect((await fakeFirestore.collection('users').get()).docs, isEmpty);
    });

    test('blocked portal signup leaves Firebase Auth untouched', () async {
      final scopedAuth = _ScopedMockAuth();
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (name, data) async {
          expect(name, 'ensurePortalAccountSignup');
          expect(data, {'orgId': 'silent-ice-hsl'});
          expect(scopedAuth.currentUser, isNull);
          throw StateError('signup disabled');
        },
      );
      await expectLater(
        portalAuth.acceptPortalInvitation(
          Invitation(
            id: 'hsl-invitation',
            orgId: 'silent-ice-hsl',
            email: _memberEmail,
            role: 'staff',
            hubIds: [],
            teamIds: [],
            invitedBy: 'admin',
            invitedByName: 'Admin',
            createdAt: DateTime.utc(2026),
            status: InvitationStatus.pending,
            token: 'exact-invite-token',
          ),
          password: 'password123',
          useExistingAccount: false,
          displayName: 'Portal Member',
        ),
        throwsStateError,
      );
      expect(scopedAuth.currentUser, isNull);
    });

    test('retries interrupted invitation acceptance with the new account',
        () async {
      final scopedAuth = _ScopedMockAuth();
      String? createdUid;
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (name, data) async {
          if (name == 'ensurePortalAccountSignup') {
            expect(scopedAuth.currentUser, isNull);
            return const <String, String>{};
          }
          expect(name, 'acceptPortalMembership');
          expect(data['displayName'], 'Portal Member');
          if (createdUid == null) {
            createdUid = scopedAuth.currentUser!.uid;
            throw StateError('request interrupted');
          }
          expect(scopedAuth.currentUser?.uid, createdUid);
          return {'customToken': 'scoped-token'};
        },
      );
      final invitation = Invitation(
        id: 'hsl-invitation',
        orgId: 'silent-ice-hsl',
        email: _memberEmail,
        role: 'staff',
        hubIds: [],
        teamIds: [],
        invitedBy: 'admin',
        invitedByName: 'Admin',
        createdAt: DateTime.utc(2026),
        status: InvitationStatus.pending,
        token: 'exact-invite-token',
      );

      await expectLater(
        portalAuth.acceptPortalInvitation(
          invitation,
          password: 'password123',
          useExistingAccount: false,
          displayName: 'Portal Member',
        ),
        throwsStateError,
      );
      expect(createdUid, isNotNull);
      expect(await portalAuth.getCurrentAppUser(), isNull);

      await portalAuth.acceptPortalInvitation(
        invitation,
        password: 'password123',
        useExistingAccount: true,
        displayName: 'Portal Member',
      );
      expect(scopedAuth.currentUser?.uid, createdUid);
      expect(scopedAuth.passwordSignIns, 1);
      expect(scopedAuth.customTokenSignIns, 1);
    });

    test(
        'deletion re-signs in with the canonical password before scope exchange',
        () async {
      final scopedAuth = _ScopedMockAuth(signedIn: true, scoped: true);
      final calls = <String>[];
      final portalAuth = AuthService(
        auth: scopedAuth,
        firestore: fakeFirestore,
        portal: portal,
        call: (name, data) async {
          calls.add(name);
          expect(scopedAuth.passwordSignIns, 1);
          expect(scopedAuth.currentUser?.uid, _canonicalUid);
          final claims =
              (await scopedAuth.currentUser!.getIdTokenResult()).claims;
          if (name == 'openPortalSession') {
            expect(claims, isEmpty);
            return {'customToken': 'scoped-token'};
          }
          expect(claims?['portalProfileId'], _hslProfileId);
          expect(data, isEmpty);
          return {'ok': true};
        },
      );

      await portalAuth.deletePortalAccount('password123');
      expect(calls, ['openPortalSession', 'deleteOwnAccount']);
      expect(scopedAuth.currentUser, isNull);
    });
  });

  group('createAccountFromInvite', () {
    test('creates Auth user and writes Firestore doc with invite data',
        () async {
      const orgId = 'invite-org';
      final invitation = Invitation(
        id: 'inv-1',
        orgId: orgId,
        email: 'eve@example.com',
        displayName: 'Eve',
        role: 'managerAdmin',
        hubIds: ['hub-a', 'hub-b'],
        teamIds: ['team-x'],
        invitedBy: 'admin-1',
        invitedByName: 'Admin',
        createdAt: DateTime.now(),
        status: InvitationStatus.pending,
        token: 'abc123',
      );

      await auth.createAccountFromInvite(
        'eve@example.com',
        'password123',
        'Eve',
        invitation,
      );

      final uid = auth.currentUser!.uid;
      final appUser = await firestore.getUser(uid);
      expect(appUser, isNotNull);
      expect(appUser!.email, 'eve@example.com');
      expect(appUser.orgId, orgId);
      expect(appUser.hubIds, ['hub-a', 'hub-b']);
      expect(appUser.teamIds, ['team-x']);
      expect(appUser.role.name, 'managerAdmin');
      // Hub IDs don't map to real hubs, so leagueIds should be empty.
      expect(appUser.leagueIds, isEmpty);

      final rawDoc = await fakeFirestore.collection('users').doc(uid).get();
      expect(rawDoc.data()!['acceptedInvitationId'], 'inv-1');
    });

    test('uses the invitation leagueIds authorized by the backend', () async {
      const orgId = 'league-org';

      // Seed org, league, and hub in Firestore.
      await firestore.createOrganization(Organization(
        id: orgId,
        name: 'League Org',
        primaryColor: '#000',
        secondaryColor: '#111',
        accentColor: '#222',
        createdAt: DateTime.now(),
        ownerId: 'admin',
      ));
      await firestore.createLeague(
          orgId,
          League(
            id: 'lg1',
            orgId: orgId,
            name: 'North',
            abbreviation: 'N',
            createdAt: DateTime.now(),
          ));
      await firestore.createHub(
          orgId,
          'lg1',
          Hub(
            id: 'hub-x',
            leagueId: 'lg1',
            orgId: orgId,
            name: 'Hub X',
            createdAt: DateTime.now(),
          ));

      // Sign out any prior user first.
      await auth.signOut();
      // Reset auth for fresh user.
      mockAuth = MockFirebaseAuth();
      auth = AuthService(auth: mockAuth, firestore: fakeFirestore);

      final invitation = Invitation(
        id: 'inv-2',
        orgId: orgId,
        email: 'frank@example.com',
        displayName: 'Frank',
        role: 'staff',
        leagueIds: ['lg1'],
        hubIds: ['hub-x'],
        teamIds: [],
        invitedBy: 'admin',
        invitedByName: 'Admin',
        createdAt: DateTime.now(),
        status: InvitationStatus.pending,
        token: 'xyz789',
      );

      await auth.createAccountFromInvite(
        'frank@example.com',
        'password123',
        'Frank',
        invitation,
      );

      final uid = auth.currentUser!.uid;
      final appUser = await firestore.getUser(uid);
      expect(appUser, isNotNull);
      expect(appUser!.hubIds, ['hub-x']);
      expect(appUser.leagueIds, ['lg1']);
    });

    test('leagueIds empty when invitation has no hubIds', () async {
      await auth.signOut();
      mockAuth = MockFirebaseAuth();
      auth = AuthService(auth: mockAuth, firestore: fakeFirestore);

      final invitation = Invitation(
        id: 'inv-3',
        orgId: 'org1',
        email: 'nohubs@example.com',
        displayName: 'No Hubs',
        role: 'staff',
        hubIds: [],
        teamIds: [],
        invitedBy: 'admin',
        invitedByName: 'Admin',
        createdAt: DateTime.now(),
        status: InvitationStatus.pending,
        token: 'token3',
      );

      await auth.createAccountFromInvite(
        'nohubs@example.com',
        'password123',
        'No Hubs',
        invitation,
      );

      final uid = auth.currentUser!.uid;
      final appUser = await firestore.getUser(uid);
      expect(appUser!.leagueIds, isEmpty);
    });
  });

  // ---------------------------------------------------------------------------
  // authStateChanges stream
  // ---------------------------------------------------------------------------

  group('authStateChanges', () {
    test('emits non-null user after sign-in and null after sign-out', () async {
      await auth.createAccount('frank@example.com', 'password123', 'Frank');

      final events = <bool>[];
      final subscription =
          auth.authStateChanges.listen((user) => events.add(user != null));

      await Future<void>.delayed(const Duration(milliseconds: 50));
      await auth.signOut();
      await Future<void>.delayed(const Duration(milliseconds: 50));

      await subscription.cancel();

      expect(events, contains(true));
      expect(events, contains(false));
    });
  });

  // ---------------------------------------------------------------------------
  // getCurrentAppUser
  // ---------------------------------------------------------------------------

  group('getCurrentAppUser', () {
    test('getCurrentAppUser returns null when not logged in', () async {
      final result = await auth.getCurrentAppUser();
      expect(result, isNull);
    });

    test('getCurrentAppUser returns AppUser when logged in and doc exists',
        () async {
      await auth.createAccount('grace@example.com', 'password123', 'Grace');
      final uid = auth.currentUser!.uid;
      await _seedUserDoc(
        fakeFirestore,
        uid: uid,
        email: 'grace@example.com',
        displayName: 'Grace',
      );

      final appUser = await auth.getCurrentAppUser();
      expect(appUser, isNotNull);
      expect(appUser!.email, 'grace@example.com');
    });

    test('getCurrentAppUser returns null when logged in but no doc', () async {
      // Create and sign in
      await auth.createAccount('helen@example.com', 'password123', 'Helen');
      await auth.signInWithEmail('helen@example.com', 'password123');

      // Manually delete the Firestore doc
      final uid = auth.currentUser!.uid;
      await fakeFirestore.collection('users').doc(uid).delete();

      // Now getting the app user should return null
      final appUser = await auth.getCurrentAppUser();
      expect(appUser, isNull);
    });
  });

  // ---------------------------------------------------------------------------
  // sendPasswordResetEmail
  // ---------------------------------------------------------------------------

  group('sendPasswordResetEmail', () {
    test('sendPasswordResetEmail calls Firebase method', () async {
      // This test just verifies the method is callable without error
      await auth.sendPasswordResetEmail('test@example.com');
      // If no exception is thrown, the test passes
      expect(true, true);
    });
  });
}

Future<void> _seedUserDoc(
  FakeFirebaseFirestore firestore, {
  required String uid,
  required String email,
  required String displayName,
}) {
  return firestore.collection(AppConstants.usersCollection).doc(uid).set({
    'id': uid,
    'email': email,
    'displayName': displayName,
    'role': 'staff',
    'orgId': 'org1',
    'hubIds': <String>[],
    'leagueIds': <String>[],
    'teamIds': <String>[],
    'createdAt': DateTime(2024).toIso8601String(),
    'isActive': true,
  });
}

const _memberEmail = 'member@example.com';
const _canonicalUid = 'canonical-uid';
const _hslProfileId =
    'portal-1111111111111111111111111111111111111111111111111111111111111111';

MockUser _member({bool scoped = false, String uid = _canonicalUid}) => MockUser(
      uid: uid,
      email: _memberEmail,
      customClaim: scoped
          ? {'portalOrgId': 'silent-ice-hsl', 'portalProfileId': _hslProfileId}
          : {},
    );

class _ScopedMockAuth extends MockFirebaseAuth {
  _ScopedMockAuth({super.signedIn = false, bool scoped = false})
      : super(mockUser: _member(scoped: scoped));

  int passwordSignIns = 0;
  int customTokenSignIns = 0;

  @override
  Future<UserCredential> signInWithEmailAndPassword({
    required String email,
    required String password,
  }) {
    passwordSignIns++;
    mockUser = _member(uid: currentUser?.uid ?? _canonicalUid);
    return super.signInWithEmailAndPassword(email: email, password: password);
  }

  @override
  Future<UserCredential> signInWithCustomToken(String token) {
    customTokenSignIns++;
    mockUser = _member(scoped: true, uid: currentUser?.uid ?? _canonicalUid);
    return super.signInWithCustomToken(token);
  }
}

Future<void> _seedPortalProfile(FakeFirebaseFirestore store) async {
  await _seedUserDoc(
    store,
    uid: _hslProfileId,
    email: _memberEmail,
    displayName: 'Portal Member',
  );
  await store.collection('users').doc(_hslProfileId).update({
    'id': _hslProfileId,
    'portalIdentityUid': _canonicalUid,
    'orgId': 'silent-ice-hsl',
  });
}

class _ProfileStreamFirestore extends FakeFirebaseFirestore {
  _ProfileStreamFirestore(this.profileSnapshots);

  final Stream<DocumentSnapshot<Map<String, dynamic>>> profileSnapshots;

  @override
  DocumentReference<Map<String, dynamic>> doc(String path) =>
      _ProfileStreamDocument(profileSnapshots);
}

// Inject the metadata events that FakeFirebaseFirestore cannot stream.
// ignore: subtype_of_sealed_class
class _ProfileStreamDocument
    implements DocumentReference<Map<String, dynamic>> {
  _ProfileStreamDocument(this.profileSnapshots);

  final Stream<DocumentSnapshot<Map<String, dynamic>>> profileSnapshots;

  @override
  Stream<DocumentSnapshot<Map<String, dynamic>>> snapshots({
    bool includeMetadataChanges = false,
    ListenSource source = ListenSource.defaultSource,
  }) =>
      profileSnapshots;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
