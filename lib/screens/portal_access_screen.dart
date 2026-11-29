import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/portal_configuration.dart';
import '../providers/auth_provider.dart';
import '../widgets/auth_flow_widgets.dart';

class PortalAccessScreen extends ConsumerWidget {
  const PortalAccessScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final brand = PortalConfiguration.current.brand;
    final user = ref.watch(currentUserProvider);
    return AuthFlowScaffold(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AuthHeroHeader(
            title: brand.displayName,
            subtitle: user.isLoading || user.valueOrNull != null
                ? 'Checking your league access…'
                : 'Sign in with an active account for this league.',
            iconAssetPath: brand.iconAssetPath,
          ),
          const SizedBox(height: 24),
          FilledButton(
            onPressed: () => ref.read(authServiceProvider).signOut(),
            child: const Text('Sign Out'),
          ),
        ],
      ),
    );
  }
}
