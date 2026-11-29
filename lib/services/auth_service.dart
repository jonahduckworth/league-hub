import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import '../models/app_user.dart';
import '../models/invitation.dart';
import '../core/constants.dart';
import '../core/portal_configuration.dart';

class PortalInvitationException implements Exception {
  const PortalInvitationException();
}

class AuthService {
  final FirebaseAuth _auth;
  final FirebaseFirestore _db;
  final PortalConfiguration _portal;

  AuthService({
    FirebaseAuth? auth,
    FirebaseFirestore? firestore,
    PortalConfiguration? portal,
  })  : _auth = auth ?? FirebaseAuth.instance,
        _db = firestore ?? FirebaseFirestore.instance,
        _portal = portal ?? PortalConfiguration.current;

  Stream<User?> get authStateChanges => _auth.authStateChanges();

  User? get currentUser => _auth.currentUser;

  Future<UserCredential> signInWithEmail(String email, String password) async {
    return _auth.signInWithEmailAndPassword(
      email: email,
      password: password,
    );
  }

  Future<void> signOut() async {
    await _auth.signOut();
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
    final doc =
        await _db.collection(AppConstants.usersCollection).doc(user.uid).get();
    return _eligibleProfile(user.uid, doc);
  }

  Stream<AppUser?> watchAppUser(String uid) => _db
      .collection(AppConstants.usersCollection)
      .doc(uid)
      .snapshots()
      .map((doc) => _eligibleProfile(uid, doc));

  AppUser? _eligibleProfile(
    String uid,
    DocumentSnapshot<Map<String, dynamic>> doc,
  ) {
    if (!doc.exists) return null;
    final appUser = AppUser.fromJson({'id': doc.id, ...doc.data()!});
    if (_portal.brand.isBranded && _auth.currentUser?.uid != uid) {
      return null;
    }
    return _portal.allowsUser(appUser) ? appUser : null;
  }

  Future<void> sendPasswordResetEmail(String email) async {
    await _auth.sendPasswordResetEmail(email: email);
  }

  Future<void> createAccountFromInvite(
    String email,
    String password,
    String displayName,
    Invitation invitation,
  ) async {
    if (!_portal.allowsOrganization(invitation.orgId)) {
      throw const PortalInvitationException();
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
