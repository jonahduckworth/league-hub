import 'dart:async';
import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import '../models/app_user.dart';
import '../models/invitation.dart';
import '../core/constants.dart';
import '../core/portal_configuration.dart';

class PortalInvitationException implements Exception {
  const PortalInvitationException();
}

class PortalSessionException implements Exception {
  const PortalSessionException(this.message);

  final String message;
}

typedef PortalAuthCallable = Future<Object?> Function(
  String name,
  Map<String, String> data,
);

typedef _PortalProfileBinding = ({String uid, String orgId, String profileId});

class AuthService {
  static final instance = AuthService();

  final FirebaseAuth _auth;
  final FirebaseFirestore _db;
  final PortalConfiguration _portal;
  final PortalAuthCallable _call;
  final _scopeChanges = StreamController<void>.broadcast();
  Future<void> _portalAuthTail = Future<void>.value();
  int _authRevision = 0;
  bool _suspendPortalScope = false;

  AuthService({
    FirebaseAuth? auth,
    FirebaseFirestore? firestore,
    PortalConfiguration? portal,
    PortalAuthCallable? call,
  })  : _auth = auth ?? FirebaseAuth.instance,
        _db = firestore ?? FirebaseFirestore.instance,
        _portal = portal ?? PortalConfiguration.current,
        _call = call ?? _callFunctions;

  static Future<Object?> _callFunctions(
    String name,
    Map<String, String> data,
  ) async {
    final functions = FirebaseFunctions.instanceFor(region: 'us-central1');
    final callable = functions.httpsCallable(
      name,
      options: HttpsCallableOptions(timeout: const Duration(seconds: 30)),
    );
    return (await callable.call<Object?>(data)).data;
  }

  Stream<User?> get authStateChanges => _portal.brand.isBranded
      ? _auth.idTokenChanges()
      : _auth.authStateChanges();

  User? get currentUser => _auth.currentUser;
  bool get isPortalScopePending => _suspendPortalScope;

  Future<UserCredential> signInWithEmail(String email, String password) {
    if (!_portal.brand.isBranded) {
      return _passwordSignIn(email, password);
    }
    return _runPortalAuth((revision) async {
      final orgId = _requirePortalOrg();
      final identity = (await _passwordSignIn(email, password)).user!;
      return _exchangePortalToken(
          'openPortalSession', {'orgId': orgId}, identity.uid, revision);
    });
  }

  Future<UserCredential> _passwordSignIn(String email, String password) =>
      _auth.signInWithEmailAndPassword(email: email, password: password);

  Future<void> signOut() => _portal.brand.isBranded
      ? _runPortalAuth((_) => _auth.signOut())
      : _auth.signOut();

  Future<void> resumePortalSession() => _runPortalAuth((revision) async {
        final identity = _requireIdentity();
        await _exchangePortalToken('openPortalSession',
            {'orgId': _requirePortalOrg()}, identity.uid, revision);
      });

  Future<UserCredential> _exchangePortalToken(
    String name,
    Map<String, String> data,
    String uid,
    int revision,
  ) async {
    _requireCurrentIdentity(uid, revision);
    final result = await _call(name, data);
    _requireCurrentIdentity(uid, revision);
    final token = result is Map ? result['customToken'] : null;
    if (token is! String || token.trim().isEmpty) {
      throw const PortalSessionException('The portal could not sign you in.');
    }
    final credential = await _auth.signInWithCustomToken(token);
    final user = credential.user;
    if (user == null || user.uid != uid) {
      await _auth.signOut();
      throw const PortalSessionException('The portal could not sign you in.');
    }
    _requireCurrentIdentity(uid, revision);
    final authorizedBinding = await _bindingFor(user);
    _requireCurrentIdentity(uid, revision);
    if (authorizedBinding == null) {
      throw const PortalSessionException('The portal could not sign you in.');
    }
    return credential;
  }

  // Native Firebase Auth operations cannot be cancelled. Serialize changes and
  // ignore stale callable responses after a sign-out or newer credential change.
  Future<T> _runPortalAuth<T>(Future<T> Function(int revision) operation) {
    final revision = ++_authRevision;
    _suspendPortalScope = true;
    _scopeChanges.add(null);
    final result = _portalAuthTail.then((_) async {
      try {
        _requireAuthRevision(revision);
        return await operation(revision);
      } finally {
        if (revision == _authRevision) {
          _suspendPortalScope = false;
          _scopeChanges.add(null);
        }
      }
    });
    _portalAuthTail =
        result.then<void>((_) {}, onError: (Object _, StackTrace __) {});
    return result;
  }

  User _requireIdentity() {
    final user = _auth.currentUser;
    if (user == null || user.email == null) {
      throw FirebaseAuthException(
        code: 'no-current-user',
        message: 'Sign in to your League Hub account.',
      );
    }
    return user;
  }

  void _requireAuthRevision(int revision) {
    if (revision != _authRevision) {
      throw const PortalSessionException('Sign in again to continue.');
    }
  }

  void _requireCurrentIdentity(String uid, int revision) {
    _requireAuthRevision(revision);
    if (_auth.currentUser?.uid != uid) {
      throw const PortalSessionException('Sign in again to continue.');
    }
  }

  String _requirePortalOrg() {
    final orgId = _portal.brand.organizationId;
    if (orgId == null || !_portal.allowsOrganization(orgId)) {
      throw const PortalSessionException('This portal is unavailable.');
    }
    return orgId;
  }

  Future<UserCredential> createAccount(
      String email, String password, String displayName) async {
    final credential = await _auth.createUserWithEmailAndPassword(
      email: email,
      password: password,
    );
    await credential.user!.updateDisplayName(displayName);
    return credential;
  }

  Future<AppUser?> getCurrentAppUser() async {
    final user = _auth.currentUser;
    if (user == null) return null;
    if (!_portal.brand.isBranded) {
      final doc = await _db
          .collection(AppConstants.usersCollection)
          .doc(user.uid)
          .get();
      return doc.exists
          ? AppUser.fromJson({'id': doc.id, ...doc.data()!})
          : null;
    }

    final revision = _authRevision;
    final binding = await _bindingFor(user);
    if (binding == null || !_canReadBinding(binding, revision)) return null;
    final doc = await _db
        .collection(AppConstants.usersCollection)
        .doc(binding.profileId)
        .get(const GetOptions(source: Source.server));
    return _canReadBinding(binding, revision)
        ? _boundProfile(binding, doc)
        : null;
  }

  Future<_PortalProfileBinding?> _bindingFor(User identity) async {
    final claims = (await identity.getIdTokenResult()).claims;
    final orgId = _portal.brand.organizationId;
    final profileId = claims?['portalProfileId'];
    if (orgId == null ||
        !_portal.allowsOrganization(orgId) ||
        claims?['portalOrgId'] != orgId ||
        profileId is! String ||
        !RegExp(r'^portal-[0-9a-f]{64}$').hasMatch(profileId)) {
      return null;
    }
    return (uid: identity.uid, orgId: orgId, profileId: profileId);
  }

  bool _canReadBinding(_PortalProfileBinding binding, int revision) =>
      !_suspendPortalScope &&
      _authRevision == revision &&
      _auth.currentUser?.uid == binding.uid;

  AppUser? _boundProfile(
    _PortalProfileBinding binding,
    DocumentSnapshot<Map<String, dynamic>> snapshot,
  ) {
    final data = snapshot.data();
    if (snapshot.metadata.isFromCache ||
        snapshot.metadata.hasPendingWrites ||
        data == null ||
        snapshot.id != binding.profileId ||
        data['id'] != binding.profileId ||
        data['portalIdentityUid'] != binding.uid ||
        data['orgId'] != binding.orgId ||
        data['isActive'] != true ||
        !const {'superAdmin', 'managerAdmin', 'staff'}.contains(data['role'])) {
      return null;
    }
    return AppUser.fromJson(data);
  }

  Stream<AppUser?> watchPortalAppUser() {
    late final StreamController<AppUser?> controller;
    StreamSubscription<User?>? identityChanges;
    StreamSubscription<void>? scopeChanges;
    StreamSubscription<DocumentSnapshot<Map<String, dynamic>>>? profileChanges;
    _PortalProfileBinding? activeBinding;
    var lookupGeneration = 0;
    var profileGeneration = 0;

    void clearProfile() {
      activeBinding = null;
      profileGeneration++;
      unawaited(profileChanges?.cancel());
      profileChanges = null;
      controller.add(null);
    }

    Future<void> verifyIdentity(User? identity) async {
      final generation = ++lookupGeneration;
      final revision = _authRevision;
      if (identity == null ||
          _suspendPortalScope ||
          _auth.currentUser?.uid != identity.uid) {
        clearProfile();
        return;
      }
      if (activeBinding?.uid != identity.uid) clearProfile();

      _PortalProfileBinding? binding;
      try {
        binding = await _bindingFor(identity);
      } catch (_) {
        if (generation == lookupGeneration) clearProfile();
        return;
      }
      if (generation != lookupGeneration) return;
      if (binding == null || !_canReadBinding(binding, revision)) {
        clearProfile();
        return;
      }
      if (binding == activeBinding) return;

      clearProfile();
      activeBinding = binding;
      final pinnedBinding = binding;
      final pinnedGeneration = profileGeneration;
      profileChanges = _db
          .doc('${AppConstants.usersCollection}/${binding.profileId}')
          .snapshots(includeMetadataChanges: true)
          .listen((snapshot) {
        if (profileGeneration != pinnedGeneration ||
            !_canReadBinding(pinnedBinding, revision)) {
          return;
        }
        // Only the server can change authorization. The last verified profile
        // stays valid for this same binding while offline or saving an edit.
        if (snapshot.metadata.isFromCache ||
            snapshot.metadata.hasPendingWrites) {
          return;
        }
        try {
          controller.add(_boundProfile(pinnedBinding, snapshot));
        } catch (_) {
          controller.add(null);
        }
      }, onError: (Object _) {
        if (profileGeneration == pinnedGeneration) clearProfile();
      });
    }

    controller = StreamController<AppUser?>(
      onListen: () {
        identityChanges = authStateChanges.listen(verifyIdentity);
        scopeChanges = _scopeChanges.stream.listen((_) {
          unawaited(verifyIdentity(_auth.currentUser));
        });
      },
      onCancel: () async {
        lookupGeneration++;
        profileGeneration++;
        await identityChanges?.cancel();
        await scopeChanges?.cancel();
        await profileChanges?.cancel();
      },
    );
    // Push registration writes to this document too. Emit changes to the
    // verified profile without restarting the session for token-only writes.
    return controller.stream.distinct(
      (previous, next) =>
          previous != null &&
          next != null &&
          previous.portalIdentityUid == next.portalIdentityUid &&
          jsonEncode(previous.toJson()) == jsonEncode(next.toJson()),
    );
  }

  Future<void> acceptPortalInvitation(
    Invitation invitation, {
    required String password,
    required bool useExistingAccount,
    String? displayName,
  }) {
    if (!_portal.brand.isBranded ||
        !_portal.allowsOrganization(invitation.orgId)) {
      throw const PortalInvitationException();
    }
    return _runPortalAuth((revision) async {
      if (!useExistingAccount) {
        await _call('ensurePortalAccountSignup', {'orgId': invitation.orgId});
        _requireAuthRevision(revision);
      }
      final credential = useExistingAccount
          ? await _passwordSignIn(invitation.email, password)
          : await _auth.createUserWithEmailAndPassword(
              email: invitation.email,
              password: password,
            );
      final identity = credential.user!;
      await _exchangePortalToken(
        'acceptPortalMembership',
        {
          'orgId': invitation.orgId,
          'invitationId': invitation.id,
          'token': invitation.token,
          if (displayName != null) 'displayName': displayName,
        },
        identity.uid,
        revision,
      );
    });
  }

  Future<void> changePortalPassword(String password, String newPassword) =>
      _reauthenticatePortal(password, (identity) async {
        await identity.updatePassword(newPassword);
      });

  Future<void> deletePortalAccount(String password) =>
      _reauthenticatePortal(password, (_) async {
        await _call('deleteOwnAccount', const {});
        await _auth.signOut();
      });

  Future<void> _reauthenticatePortal(
    String password,
    Future<void> Function(User identity) operation,
  ) =>
      _runPortalAuth((revision) async {
        final identity = _requireIdentity();
        if (await _bindingFor(identity) == null) {
          throw const PortalSessionException('Sign in again to continue.');
        }
        _requireCurrentIdentity(identity.uid, revision);
        final passwordIdentity =
            (await _passwordSignIn(identity.email!, password)).user;
        if (passwordIdentity?.uid != identity.uid) {
          await _auth.signOut();
          throw const PortalSessionException('Sign in again to continue.');
        }
        final scoped = await _exchangePortalToken(
          'openPortalSession',
          {'orgId': _requirePortalOrg()},
          identity.uid,
          revision,
        );
        try {
          await operation(scoped.user!);
        } finally {
          if (revision == _authRevision &&
              _auth.currentUser?.uid == identity.uid) {
            // Password operations may replace the scoped credential. Restore
            // it before the portal can access documents or register pushes.
            try {
              if (await _bindingFor(_auth.currentUser!) == null) {
                await _exchangePortalToken('openPortalSession',
                    {'orgId': _requirePortalOrg()}, identity.uid, revision);
              }
            } catch (_) {
              // Access stays gated until the user retries the portal exchange.
            }
          }
        }
      });

  Future<void> sendPasswordResetEmail(String email) async {
    await _auth.sendPasswordResetEmail(email: email);
  }

  Future<void> createAccountFromInvite(
    String email,
    String password,
    String displayName,
    Invitation invitation,
  ) async {
    if (_portal.brand.isBranded) {
      return acceptPortalInvitation(
        invitation,
        password: password,
        useExistingAccount: false,
        displayName: displayName,
      );
    }
    final credential = await _auth.createUserWithEmailAndPassword(
      email: email,
      password: password,
    );
    await credential.user!.updateDisplayName(displayName);
    final uid = credential.user!.uid;
    final role = UserRole.values.firstWhere(
      (e) => e.name == invitation.role,
      orElse: () => UserRole.staff,
    );
    final user = AppUser(
      id: uid,
      email: email,
      displayName: displayName,
      role: role,
      orgId: invitation.orgId,
      hubIds: invitation.hubIds,
      leagueIds: invitation.leagueIds,
      teamIds: invitation.teamIds,
      createdAt: DateTime.now(),
      isActive: true,
    );
    await _db.collection(AppConstants.usersCollection).doc(uid).set({
      ...user.toJson(),
      'acceptedInvitationId': invitation.id,
    });
  }
}
