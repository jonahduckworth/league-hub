import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:firebase_auth/firebase_auth.dart';
import '../core/portal_configuration.dart';
import '../models/app_user.dart';
import '../services/auth_service.dart';
import '../services/messaging_service.dart';

final authServiceProvider = Provider<AuthService>((ref) => AuthService());

/// Messaging service — should be overridden at the ProviderScope level with the
/// router instance so deep linking works.
final messagingServiceProvider =
    Provider<MessagingService>((ref) => MessagingService());

final authStateProvider = StreamProvider<User?>((ref) {
  return ref.watch(authServiceProvider).authStateChanges;
});

final _portalUserProvider = StreamProvider<AppUser?>((ref) {
  final user = ref.watch(authStateProvider).valueOrNull;
  if (user == null) return Stream.value(null);
  return ref.read(authServiceProvider).watchAppUser(user.uid);
});

final currentUserProvider = FutureProvider<AppUser?>((ref) async {
  final authState = ref.watch(authStateProvider);
  final firebaseUser = authState.valueOrNull;
  if (firebaseUser == null) return null;
  if (PortalConfiguration.current.brand.isBranded) {
    return ref.watch(_portalUserProvider.future);
  }
  return ref.read(authServiceProvider).getCurrentAppUser();
});
