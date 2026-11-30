import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:liquid_glass_widgets/liquid_glass_widgets.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'core/portal_configuration.dart';
import 'core/scroll_behavior.dart';
import 'core/theme.dart';
import 'core/firebase_emulator.dart';
import 'firebase_options.dart';
import 'navigation/router.dart';
import 'providers/auth_provider.dart';
import 'services/app_badge_service.dart';
import 'services/messaging_service.dart';
import 'widgets/app_glass.dart';
import 'widgets/connectivity_banner.dart';
import 'widgets/error_boundary.dart';
import 'widgets/mandatory_update_coordinator.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await LiquidGlassWidgets.initialize();
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      statusBarIconBrightness: Brightness.light,
      statusBarBrightness: Brightness.dark,
    ),
  );
  final portal = PortalConfiguration.current;
  if (portal.brand.isBranded) {
    try {
      if (!portal.isConfigured || kIsWeb) {
        throw StateError('Portal configuration is missing.');
      }
      final package = await PackageInfo.fromPlatform();
      final expectedPackage = switch (defaultTargetPlatform) {
        TargetPlatform.android => portal.brand.androidApplicationId,
        TargetPlatform.iOS => portal.brand.iosBundleId,
        _ => null,
      };
      if (package.packageName != expectedPackage) {
        throw StateError('Portal package does not match its configuration.');
      }
      // The branded registrations come from the selected Android resources
      // and iOS plist. Never fall back to the existing League Hub app ID.
      final firebaseApp = await Firebase.initializeApp();
      if (firebaseApp.options.projectId != 'jdb-league-hub') {
        throw StateError('Portal Firebase project does not match.');
      }
    } catch (_) {
      runApp(_PortalStartupError(portal.brand.displayName));
      return;
    }
  } else {
    await Firebase.initializeApp(
        options: DefaultFirebaseOptions.currentPlatform);
  }
  await configureFirebaseEmulators();

  // Firebase Messaging has no local emulator, so keep it entirely disabled
  // when Auth and Firestore are pointed at local services.
  if (!useFirebaseEmulators) {
    FirebaseMessaging.onBackgroundMessage(firebaseMessagingBackgroundHandler);
  }

  // ---------- Global error handling ----------

  // Replace the default red-screen error widget with a friendlier fallback.
  ErrorWidget.builder = appErrorWidget;

  // Catch Flutter framework errors (layout, build, painting).
  FlutterError.onError = (FlutterErrorDetails details) {
    FlutterError.presentError(details);
    debugPrint('FlutterError: ${details.exceptionAsString()}');
  };

  // Catch async errors that escape the Flutter framework (Dart zone / isolate).
  PlatformDispatcher.instance.onError = (error, stack) {
    debugPrint('PlatformError: $error\n$stack');
    return true; // Prevents the runtime from terminating the app.
  };

  runApp(
    LiquidGlassWidgets.wrap(
      adaptiveQuality: true,
      theme: GlassThemeData.simple(
        blur: 7,
        thickness: 34,
        quality: GlassQuality.standard,
        chromaticAberration: 0.18,
        lightIntensity: 1.2,
        saturation: 1.16,
      ),
      child: ProviderScope(
        overrides: [
          messagingServiceProvider.overrideWithValue(
            MessagingService(
              router: router,
              enabled: !useFirebaseEmulators,
              portalOrgId: portal.brand.organizationId,
            ),
          ),
        ],
        child: const LeagueHubApp(),
      ),
    ),
  );
}

class _PortalStartupError extends StatelessWidget {
  const _PortalStartupError(this.displayName);

  final String displayName;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: displayName,
      debugShowCheckedModeBanner: false,
      home: const Scaffold(
        body: Center(
          child: Padding(
            padding: EdgeInsets.all(24),
            child: Text(
              'This portal could not start. Contact your league administrator.',
              textAlign: TextAlign.center,
            ),
          ),
        ),
      ),
    );
  }
}

class LeagueHubApp extends ConsumerStatefulWidget {
  const LeagueHubApp({super.key});

  @override
  ConsumerState<LeagueHubApp> createState() => _LeagueHubAppState();
}

class _LeagueHubAppState extends ConsumerState<LeagueHubApp>
    with WidgetsBindingObserver {
  String? _notificationsUserId;
  String? _notificationsIdentityUid;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(ref.read(appBadgeServiceProvider).setBadgeCount(0));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    unawaited(ref.read(appBadgeServiceProvider).setBadgeCount(0));
    final userState = ref.read(currentUserProvider);
    final branded = PortalConfiguration.current.brand.isBranded;
    final user = branded ? userState.asData?.value : userState.valueOrNull;
    if (user == null ||
        (branded &&
            (ref.read(authServiceProvider).isPortalScopePending ||
                ref.read(authServiceProvider).currentUser?.uid !=
                    user.portalIdentityUid))) {
      return;
    }
    unawaited(
      ref.read(messagingServiceProvider).refreshTokenRegistration(user.id),
    );
  }

  @override
  Widget build(BuildContext context) {
    // Watch auth state to initialize notifications when a user signs in.
    final portal = PortalConfiguration.current;
    final userAsync = ref.watch(currentUserProvider);
    final profile = portal.brand.isBranded
        ? userAsync.asData?.value
        : userAsync.valueOrNull;
    final firebaseUid = portal.brand.isBranded
        ? ref.watch(authStateProvider).asData?.value?.uid
        : null;
    final user = !portal.brand.isBranded ||
            (firebaseUid != null &&
                profile?.portalIdentityUid == firebaseUid &&
                !ref.read(authServiceProvider).isPortalScopePending)
        ? profile
        : null;

    if (user != null && _notificationsUserId != user.id) {
      _notificationsUserId = user.id;
      _notificationsIdentityUid = user.portalIdentityUid;
      unawaited(Future<void>.microtask(() async {
        if (_notificationsUserId == user.id &&
            (!portal.brand.isBranded ||
                (!ref.read(authServiceProvider).isPortalScopePending &&
                    ref.read(authServiceProvider).currentUser?.uid ==
                        user.portalIdentityUid))) {
          await ref.read(messagingServiceProvider).initialize(user.id);
        }
      }));
    } else if (user == null && _notificationsUserId != null) {
      final previousUserId = _notificationsUserId!;
      final previousIdentityUid = _notificationsIdentityUid;
      _notificationsUserId = null;
      _notificationsIdentityUid = null;
      final messaging = ref.read(messagingServiceProvider);
      messaging.clearActiveUser();
      if (portal.brand.isBranded &&
          firebaseUid == previousIdentityUid &&
          previousIdentityUid != null) {
        unawaited(messaging.removeToken(previousUserId));
      }
    }

    return MaterialApp.router(
      title: portal.brand.displayName,
      theme: AppTheme.lightTheme,
      scrollBehavior: const LeagueHubScrollBehavior(),
      routerConfig: router,
      debugShowCheckedModeBanner: false,
      builder: (context, child) {
        // Apply global update, connectivity, and error handling to every route.
        return AppGlassRouteBackground(
          child: MandatoryUpdateCoordinator(
            child: ConnectivityBanner(
              child: ErrorBoundary(
                child: child ?? const SizedBox.shrink(),
              ),
            ),
          ),
        );
      },
    );
  }
}
