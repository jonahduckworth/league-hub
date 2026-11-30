import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../core/portal_configuration.dart';
import '../providers/auth_provider.dart';
import '../widgets/auth_flow_widgets.dart';

class PortalAccessScreen extends ConsumerStatefulWidget {
  const PortalAccessScreen({super.key});

  @override
  ConsumerState<PortalAccessScreen> createState() => _PortalAccessScreenState();
}

class _PortalAccessScreenState extends ConsumerState<PortalAccessScreen> {
  bool _retrying = false;
  String? _error;

  Future<void> _retry() async {
    setState(() {
      _retrying = true;
      _error = null;
    });
    try {
      await ref.read(authServiceProvider).resumePortalSession();
    } on FirebaseFunctionsException catch (error) {
      if (mounted) {
        setState(
            () => _error = error.message ?? 'Unable to verify league access.');
      }
    } catch (_) {
      if (mounted) setState(() => _error = 'Unable to verify league access.');
    } finally {
      if (mounted) setState(() => _retrying = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final brand = PortalConfiguration.current.brand;
    final user = ref.watch(currentUserProvider);
    final pending =
        _retrying || ref.watch(authServiceProvider).isPortalScopePending;
    return AuthFlowScaffold(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AuthHeroHeader(
            title: brand.displayName,
            subtitle: pending || user.isLoading || user.asData?.value != null
                ? 'Checking your league access…'
                : 'Sign in with an active account for this league.',
            iconAssetPath: brand.iconAssetPath,
          ),
          if (_error case final error?) ...[
            const SizedBox(height: 12),
            Text(error),
          ],
          const SizedBox(height: 24),
          FilledButton(
            onPressed: pending ? null : _retry,
            child: const Text('Retry Access'),
          ),
          TextButton(
            onPressed: pending ? null : () => context.push('/accept-invite'),
            child: const Text('Accept Invitation'),
          ),
          TextButton(
            onPressed: () => ref.read(authServiceProvider).signOut(),
            child: const Text('Sign Out'),
          ),
        ],
      ),
    );
  }
}
