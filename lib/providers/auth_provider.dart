import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:firebase_auth/firebase_auth.dart';
import '../core/portal_configuration.dart';
import '../models/app_user.dart';
import '../services/auth_service.dart';
import '../services/messaging_service.dart';

final authServiceProvider =
    Provider<AuthService>((ref) => AuthService.instance);

/// Messaging service — should be overridden at the ProviderScope level with the
/// router instance so deep linking works.
final messagingServiceProvider =
    Provider<MessagingService>((ref) => MessagingService());

final authStateProvider = StreamProvider<User?>((ref) {
  return ref.watch(authServiceProvider).authStateChanges;
});

final _portalUserProvider = StreamProvider<AppUser?>((ref) {
  return ref.watch(authServiceProvider).watchPortalAppUser();
});

final currentUserProvider = FutureProvider<AppUser?>((ref) async {
  if (PortalConfiguration.current.brand.isBranded) {
    return ref.watch(_portalUserProvider.future);
  }
  final authState = ref.watch(authStateProvider);
  if (authState.valueOrNull == null) return null;
  return ref.read(authServiceProvider).getCurrentAppUser();
});
