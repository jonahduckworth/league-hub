import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:liquid_glass_widgets/liquid_glass_widgets.dart';
import '../../core/design_system.dart';
import '../../core/league_branding.dart';
import '../../core/theme.dart';
import '../../models/app_user.dart';
import '../../models/hub.dart';
import '../../models/invitation.dart';
import '../../models/league.dart';
import '../../models/team.dart';
import '../../providers/auth_provider.dart';
import '../../providers/data_providers.dart';
import '../../services/authorized_firestore_service.dart';
import '../../services/permission_service.dart';
import '../../core/utils.dart';
import '../../widgets/app_glass.dart';
import '../../widgets/app_shell_header.dart';
import '../../widgets/app_shell_scaffold.dart';
import '../../widgets/app_motion.dart';
import '../../widgets/app_states.dart';
import '../../widgets/avatar_widget.dart';
import '../../widgets/confirmation_dialog.dart';
import '../../widgets/empty_state.dart';
import '../../widgets/entity_avatar.dart';
import '../../widgets/glass_form_widgets.dart';
import '../../widgets/status_badge.dart';

class UserManagementScreen extends ConsumerStatefulWidget {
  const UserManagementScreen({super.key});

  @override
  ConsumerState<UserManagementScreen> createState() =>
      _UserManagementScreenState();
}

class _UserManagementScreenState extends ConsumerState<UserManagementScreen> {
  final _searchController = TextEditingController();
  String _searchQuery = '';
  String _roleFilter = 'All';

  static const _roleFilters = ['All', 'Admin', 'Manager', 'Staff'];

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  List<AppUser> _filtered(List<AppUser> users) {
    final filtered = users.where((u) {
      final matchesSearch = _searchQuery.isEmpty ||
          u.displayName.toLowerCase().contains(_searchQuery.toLowerCase()) ||
          u.email.toLowerCase().contains(_searchQuery.toLowerCase()) ||
          (u.title?.toLowerCase().contains(_searchQuery.toLowerCase()) ??
              false);
      final matchesRole = _roleFilter == 'All' || u.roleLabel == _roleFilter;
      return matchesSearch && matchesRole;
    }).toList();

    filtered.sort(_compareUsersByLastName);
    return filtered;
  }

  int _compareUsersByLastName(AppUser a, AppUser b) {
    final aName = _nameSortParts(a.displayName);
    final bName = _nameSortParts(b.displayName);
    final lastName = aName.last.compareTo(bName.last);
    if (lastName != 0) return lastName;
    final firstName = aName.first.compareTo(bName.first);
    if (firstName != 0) return firstName;
    return a.email.toLowerCase().compareTo(b.email.toLowerCase());
  }

  ({String first, String last}) _nameSortParts(String displayName) {
    final parts = displayName
        .trim()
        .toLowerCase()
        .split(RegExp(r'\s+'))
        .where((part) => part.isNotEmpty)
        .toList();
    if (parts.isEmpty) {
      return (first: '', last: '');
    }
    if (parts.length == 1) {
      return (first: '', last: parts.first);
    }
    return (
      first: parts.take(parts.length - 1).join(' '),
      last: parts.last,
    );
  }

  @override
  Widget build(BuildContext context) {
    final usersAsync = ref.watch(orgUsersProvider);
    final pendingCount = ref.watch(pendingInviteCountProvider);
    final leagues = ref.watch(leaguesProvider).valueOrNull ?? [];
    final headerLeague = resolveHeaderLeague(leagues, null);
    final topContentPadding = appShellTopPadding(context);
    final bottomContentPadding = appShellBottomPadding(context, extra: 98);

    return AppShellScaffold(
      header: AppShellHeader(
        title: 'User Management',
        leadingIcon: Icons.manage_accounts_outlined,
        leadingImageUrl: headerLeague?.logoUrl,
        leadingLabel: headerLeague?.logoUrl?.isNotEmpty == true
            ? headerLeague?.name
            : null,
        showBackButton: true,
        backFallbackLocation: '/settings',
        actions: [
          if (pendingCount > 0)
            _HeaderInviteButton(
              count: pendingCount,
              onTap: () => context.push('/settings/users/invitations'),
            ),
        ],
      ),
      floatingActionButton: _GlassInviteButton(
        onTap: () => context.push('/settings/users/invite'),
      ),
      child: usersAsync.when(
        loading: () => const AppLoadingState(label: 'Loading users…'),
        error: (e, _) => AppErrorState(
          title: 'Unable to load users',
          message: 'Check your connection and try again.',
          onRetry: () => ref.invalidate(orgUsersProvider),
        ),
        data: (users) {
          final filtered = _filtered(users);
          return ListView(
            padding: EdgeInsets.fromLTRB(
              16,
              topContentPadding,
              16,
              bottomContentPadding,
            ),
            children: [
              _buildSearchBar(),
              const SizedBox(height: 12),
              _buildFilterChips(),
              const SizedBox(height: 14),
              if (filtered.isEmpty)
                const Padding(
                  padding: EdgeInsets.only(top: 96),
                  child: EmptyState(
                    icon: Icons.people_outline,
                    title: 'No users found',
                  ),
                )
              else
                for (final entry in filtered.asMap().entries)
                  AppMotionReveal(
                    index: entry.key,
                    child: _UserCard(user: entry.value),
                  ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildSearchBar() {
    return AppGlassSurface(
      height: 44,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      radius: 22,
      child: Row(
        children: [
          const Icon(
            Icons.search,
            color: AppGlassColors.inkSecondary,
            size: 22,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: TextField(
              controller: _searchController,
              cursorColor: AppGlassColors.accent,
              textInputAction: TextInputAction.search,
              style: const TextStyle(
                color: AppGlassColors.ink,
                fontSize: 14,
                fontWeight: FontWeight.w600,
              ),
              decoration: const InputDecoration(
                hintText: 'Search by name or email...',
                hintStyle: TextStyle(
                  color: AppGlassColors.inkMuted,
                  fontSize: 14,
                  fontWeight: FontWeight.w500,
                ),
                isDense: true,
                filled: false,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                contentPadding: EdgeInsets.zero,
              ),
              onChanged: (v) => setState(() => _searchQuery = v),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildFilterChips() {
    return SizedBox(
      height: 40,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: EdgeInsets.zero,
        children: _roleFilters.map((label) {
          final selected = _roleFilter == label;
          return Padding(
            padding: const EdgeInsets.only(right: 8),
            child: _GlassFilterChip(
              key: ValueKey('role-filter-$label'),
              label: Text(label),
              selected: selected,
              onSelected: () => setState(() => _roleFilter = label),
            ),
          );
        }).toList(),
      ),
    );
  }
}

// --- User Card ---

class _UserCard extends ConsumerWidget {
  final AppUser user;
  const _UserCard({required this.user});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return GestureDetector(
      onTap: () => context.push('/settings/users/${user.id}'),
      onLongPress: () => _showDeactivateDialog(context, ref),
      child: AppGlassSurface(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(14),
        radius: 22,
        child: Row(
          children: [
            Stack(
              children: [
                AvatarWidget(
                  name: user.displayName,
                  imageUrl: user.avatarUrl,
                  size: 48,
                  backgroundColor: AppUtils.roleColor(user.role)
                      .withValues(alpha: user.isActive ? 0.75 : 0.28),
                ),
                if (!user.isActive)
                  Positioned(
                    right: 0,
                    bottom: 0,
                    child: Container(
                      padding: const EdgeInsets.all(2),
                      decoration: const BoxDecoration(
                        color: AppColors.danger,
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(Icons.block,
                          size: 10, color: Colors.white),
                    ),
                  ),
              ],
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          user.displayName,
                          style: TextStyle(
                            fontSize: 15,
                            fontWeight: FontWeight.w800,
                            color: user.isActive
                                ? AppGlassColors.ink
                                : AppGlassColors.inkMuted,
                          ),
                        ),
                      ),
                      StatusBadge(
                          label: user.roleLabel,
                          color: AppUtils.roleColor(user.role)),
                    ],
                  ),
                  const SizedBox(height: 2),
                  if (user.title != null) ...[
                    Text(
                      user.title!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 13,
                        color: AppGlassColors.accent,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 2),
                  ],
                  Text(user.email,
                      style: const TextStyle(
                          fontSize: 13, color: AppGlassColors.inkSecondary)),
                  if (user.hubIds.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      '${user.hubIds.length} hub${user.hubIds.length == 1 ? '' : 's'}',
                      style: const TextStyle(
                          fontSize: 12, color: AppGlassColors.inkMuted),
                    ),
                  ],
                  if (!user.isActive) ...[
                    const SizedBox(height: 4),
                    const Text('Inactive',
                        style: TextStyle(
                            fontSize: 12,
                            color: AppGlassColors.rose,
                            fontWeight: FontWeight.w500)),
                  ],
                ],
              ),
            ),
            const Icon(Icons.chevron_right,
                color: AppGlassColors.inkMuted, size: 20),
          ],
        ),
      ),
    );
  }

  Future<void> _showDeactivateDialog(
      BuildContext context, WidgetRef ref) async {
    final action = user.isActive ? 'Deactivate' : 'Reactivate';
    final ok = await showConfirmationDialog(
      context,
      title: '$action User',
      message: user.isActive
          ? 'Deactivate ${user.displayName}? They will lose access to the app.'
          : 'Reactivate ${user.displayName}? They will regain access.',
      confirmLabel: action,
      confirmColor: user.isActive ? AppColors.danger : AppColors.success,
    );
    if (ok != true) return;

    try {
      final currentUser = await ref.read(currentUserProvider.future);
      if (!context.mounted) return;
      if (currentUser == null) {
        AppUtils.showErrorSnackBar(context, 'User not authenticated');
        return;
      }
      final authorizedSvc = ref.read(authorizedFirestoreServiceProvider);
      if (user.isActive) {
        await authorizedSvc.deactivateUser(currentUser, user);
      } else {
        await authorizedSvc.reactivateUser(currentUser, user);
      }
    } on PermissionDeniedException catch (e) {
      if (context.mounted) {
        AppUtils.showErrorSnackBar(context, 'Permission denied: $e');
      }
    } catch (e) {
      if (context.mounted) {
        AppUtils.showErrorSnackBar(context, 'Error: $e');
      }
    }
  }
}

// --- Pending Invitations Page ---

class PendingInvitationsScreen extends ConsumerWidget {
  const PendingInvitationsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final pending = ref.watch(activePendingInvitationsProvider);
    final leagues = ref.watch(leaguesProvider).valueOrNull ?? [];
    final headerLeague = resolveHeaderLeague(leagues, null);

    return AppShellScaffold(
      header: AppShellHeader(
        title: 'Pending Invitations',
        leadingIcon: Icons.mark_email_unread_outlined,
        leadingImageUrl: headerLeague?.logoUrl,
        leadingLabel: headerLeague?.logoUrl?.isNotEmpty == true
            ? headerLeague?.name
            : null,
        showBackButton: true,
        backFallbackLocation: '/settings/users',
      ),
      child: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          appShellTopPadding(context),
          16,
          appShellBottomPadding(context, extra: 24),
        ),
        children: [
          if (pending.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 96),
              child: EmptyState(
                icon: Icons.mark_email_read_outlined,
                title: 'No pending invitations',
              ),
            )
          else
            for (var i = 0; i < pending.length; i++) ...[
              _InvitationTile(invite: pending[i]),
              if (i != pending.length - 1) const SizedBox(height: 10),
            ],
        ],
      ),
    );
  }
}

class _InvitationTile extends StatelessWidget {
  final Invitation invite;
  const _InvitationTile({required this.invite});

  @override
  Widget build(BuildContext context) {
    return AppGlassSurface(
      padding: const EdgeInsets.all(14),
      radius: 20,
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: AppGlassColors.accent.withValues(alpha: 0.16),
              shape: BoxShape.circle,
              border: Border.all(
                color: AppGlassColors.accent.withValues(alpha: 0.26),
              ),
            ),
            child: const Icon(Icons.mail_outline,
                color: AppGlassColors.accent, size: 21),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  invite.email,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: AppGlassColors.ink,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 3),
                Text(
                  '${invite.roleLabel} · Invited by ${invite.invitedByName}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: AppGlassColors.inkMuted,
                    fontSize: 12,
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            icon: const Icon(Icons.copy, color: AppGlassColors.inkMuted),
            onPressed: () {
              Clipboard.setData(ClipboardData(text: invite.token));
              AppUtils.showInfoSnackBar(context, 'Invite code copied!');
            },
            tooltip: 'Copy invite code',
          ),
        ],
      ),
    );
  }
}

// --- Invite User Page ---

class InviteUserScreen extends ConsumerStatefulWidget {
  const InviteUserScreen({super.key});

  @override
  ConsumerState<InviteUserScreen> createState() => _InviteUserScreenState();
}

class _InviteUserScreenState extends ConsumerState<InviteUserScreen> {
  final _emailController = TextEditingController();
  final _nameController = TextEditingController();
  String _selectedRole = 'staff';
  final Set<String> _selectedHubIds = {};
  final Set<String> _selectedTeamIds = {};
  bool _isLoading = false;
  bool _hubsLoading = true;
  bool _teamsLoading = true;
  List<League> _leagues = [];
  List<Hub> _allHubs = [];
  List<Team> _allTeams = [];

  @override
  void initState() {
    super.initState();
    _loadHubs();
  }

  Future<void> _loadHubs() async {
    final org = ref.read(organizationProvider).valueOrNull;
    if (org == null) {
      setState(() {
        _hubsLoading = false;
        _teamsLoading = false;
      });
      return;
    }
    final svc = ref.read(firestoreServiceProvider);
    final leagues = await svc.getLeagues(org.id).first;
    final hubs = await svc.getAllHubsFlat(org.id);
    final teams = await svc.getAllTeamsFlat(org.id);
    if (mounted) {
      setState(() {
        _leagues = leagues;
        _allHubs = hubs;
        _allTeams = teams;
        _hubsLoading = false;
        _teamsLoading = false;
      });
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _nameController.dispose();
    super.dispose();
  }

  Set<String> _selectedTeamIdsForSelectedHubs() {
    final availableTeamIds = _allTeams
        .where((team) => _selectedHubIds.contains(team.hubId))
        .map((team) => team.id)
        .toSet();
    return _selectedTeamIds.intersection(availableTeamIds);
  }

  Future<void> _sendInvite() async {
    final email = _emailController.text.trim();
    if (email.isEmpty) {
      AppUtils.showErrorSnackBar(context, 'Email is required');
      return;
    }

    setState(() => _isLoading = true);
    try {
      final org = ref.read(organizationProvider).valueOrNull;
      final currentUser = await ref.read(currentUserProvider.future);
      if (org == null || currentUser == null) return;
      if (currentUser.role == UserRole.managerAdmin &&
          _selectedHubIds.isEmpty) {
        if (mounted) {
          AppUtils.showErrorSnackBar(
            context,
            'Select at least one of your assigned hubs.',
          );
        }
        return;
      }

      final createdAt = DateTime.now();
      final invitation = Invitation(
        id: '',
        orgId: org.id,
        email: email,
        displayName: _nameController.text.trim().isEmpty
            ? null
            : _nameController.text.trim(),
        role: _selectedRole,
        leagueIds: _allHubs
            .where((hub) => _selectedHubIds.contains(hub.id))
            .map((hub) => hub.leagueId)
            .toSet()
            .toList(),
        hubIds: _selectedHubIds.toList(),
        teamIds: _selectedTeamIdsForSelectedHubs().toList(),
        invitedBy: currentUser.id,
        invitedByName: currentUser.displayName,
        createdAt: createdAt,
        expiresAt: createdAt.add(const Duration(days: 7)),
        status: InvitationStatus.pending,
        token: '',
      );

      final authorizedSvc = ref.read(authorizedFirestoreServiceProvider);
      final token =
          await authorizedSvc.createInvitation(currentUser, org.id, invitation);
      if (!mounted) return;
      _showSuccessDialog(context, token);
    } on PermissionDeniedException catch (e) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Permission denied: $e');
      }
    } catch (e) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Failed to send invite: $e');
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  void _showSuccessDialog(BuildContext context, String token) {
    showDialog(
      context: context,
      animationStyle: AppMotion.overlayStyle(context),
      barrierColor: Colors.black.withValues(alpha: 0.56),
      builder: (_) => Dialog(
        insetPadding: const EdgeInsets.symmetric(horizontal: 24),
        backgroundColor: Colors.transparent,
        elevation: 0,
        child: AppGlassSurface(
          radius: 30,
          padding: const EdgeInsets.all(22),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Invitation Created',
                style: TextStyle(
                  color: AppGlassColors.ink,
                  fontSize: 22,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 10),
              const Text(
                'Share this invite code with the user. They can enter it on the Accept Invitation screen.',
                style: TextStyle(
                  color: AppGlassColors.inkSecondary,
                  height: 1.35,
                ),
              ),
              const SizedBox(height: 16),
              AppGlassSurface(
                padding: const EdgeInsets.all(12),
                radius: 18,
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        token,
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                          color: AppGlassColors.accent,
                        ),
                      ),
                    ),
                    IconButton(
                      icon: const Icon(Icons.copy,
                          color: AppGlassColors.ink, size: 20),
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: token));
                        AppUtils.showInfoSnackBar(context, 'Copied!');
                      },
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  AppGlassSurface(
                    onTap: () {
                      Navigator.pop(context);
                      context.go('/settings/users');
                    },
                    padding: const EdgeInsets.symmetric(
                        horizontal: 20, vertical: 12),
                    radius: 18,
                    child: const Text(
                      'Done',
                      style: TextStyle(
                        color: AppGlassColors.ink,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final leagues = ref.watch(leaguesProvider).valueOrNull ?? [];
    final headerLeague = resolveHeaderLeague(leagues, null);
    final currentUser = ref.watch(currentUserProvider).valueOrNull;
    final invitableRoles = currentUser == null
        ? const <UserRole>[]
        : const PermissionService().invitableRoles(currentUser);
    final availableHubs = currentUser?.role == UserRole.managerAdmin
        ? _allHubs.where((hub) => currentUser!.hubIds.contains(hub.id)).toList()
        : _allHubs;
    final availableHubIds = availableHubs.map((hub) => hub.id).toSet();
    final availableTeams = _allTeams
        .where((team) =>
            availableHubIds.contains(team.hubId) &&
            (currentUser?.role != UserRole.managerAdmin ||
                currentUser!.teamIds.contains(team.id)))
        .toList();

    return AppShellScaffold(
      header: AppShellHeader(
        title: 'Invite User',
        leadingIcon: Icons.person_add_alt_1_outlined,
        leadingImageUrl: headerLeague?.logoUrl,
        leadingLabel: headerLeague?.logoUrl?.isNotEmpty == true
            ? headerLeague?.name
            : null,
        showBackButton: true,
        backFallbackLocation: '/settings/users',
      ),
      child: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          appShellTopPadding(context),
          16,
          appShellBottomPadding(context, extra: 24),
        ),
        children: [
          const GlassFormSectionLabel('User Details'),
          const SizedBox(height: 8),
          GlassTextFormField(
            controller: _emailController,
            labelText: 'Email *',
            hintText: 'name@example.com',
            leadingIcon: Icons.email_outlined,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            textInputAction: TextInputAction.next,
          ),
          const SizedBox(height: 12),
          GlassTextFormField(
            controller: _nameController,
            labelText: 'Display Name',
            hintText: 'Optional',
            leadingIcon: Icons.person_outline,
            textInputAction: TextInputAction.done,
          ),
          const SizedBox(height: 18),
          const GlassFormSectionLabel('Role'),
          const SizedBox(height: 8),
          _buildRolePicker(invitableRoles),
          const SizedBox(height: 18),
          const GlassFormSectionLabel('Hub Access'),
          const SizedBox(height: 8),
          _buildHubPicker(availableHubs),
          const SizedBox(height: 18),
          const GlassFormSectionLabel('Team Access'),
          const SizedBox(height: 8),
          _buildTeamPicker(availableTeams),
          const SizedBox(height: 22),
          GlassSubmitButton(
            label: 'Send Invite',
            isLoading: _isLoading,
            onTap: _isLoading ? null : _sendInvite,
          ),
        ],
      ),
    );
  }

  Widget _buildRolePicker(List<UserRole> roles) {
    return AppGlassSurface(
      padding: EdgeInsets.zero,
      radius: 20,
      child: Column(
        children: [
          RadioGroup<String>(
            groupValue: _selectedRole,
            onChanged: (v) => setState(() {
              if (v != null) _selectedRole = v;
            }),
            child: Column(
              children: [
                for (var index = 0; index < roles.length; index++) ...[
                  GlassRadioTile<String>(
                    label: _roleLabel(roles[index]),
                    description: _roleDescription(roles[index]),
                    value: roles[index].name,
                  ),
                  if (index != roles.length - 1) const _GlassDivider(),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildHubPicker(List<Hub> availableHubs) {
    if (_hubsLoading) {
      return const Center(
          child: Padding(
        padding: EdgeInsets.all(16),
        child: CircularProgressIndicator(color: AppGlassColors.accent),
      ));
    }
    if (availableHubs.isEmpty) {
      return const Text('No hubs available',
          style: TextStyle(color: AppGlassColors.inkMuted));
    }

    final hubsByLeague = <String, List<Hub>>{};
    for (final hub in availableHubs) {
      hubsByLeague.putIfAbsent(hub.leagueId, () => []).add(hub);
    }

    return AppGlassSurface(
      padding: const EdgeInsets.symmetric(vertical: 6),
      radius: 20,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final entry in hubsByLeague.entries) ...[
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              child: Text(
                _leagueName(entry.key),
                style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.bold,
                    color: AppGlassColors.inkMuted,
                    letterSpacing: 0.5),
              ),
            ),
            for (final hub in entry.value)
              GlassCheckTile(
                title: hub.name,
                subtitle: hub.location,
                value: _selectedHubIds.contains(hub.id),
                onChanged: (checked) {
                  setState(() {
                    if (checked == true) {
                      _selectedHubIds.add(hub.id);
                    } else {
                      _selectedHubIds.remove(hub.id);
                      _selectedTeamIds.removeWhere((teamId) {
                        final team = _allTeams.cast<Team?>().firstWhere(
                              (team) => team?.id == teamId,
                              orElse: () => null,
                            );
                        return team?.hubId == hub.id;
                      });
                    }
                  });
                },
              ),
          ],
        ],
      ),
    );
  }

  Widget _buildTeamPicker(List<Team> availableTeams) {
    if (_teamsLoading) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(16),
          child: CircularProgressIndicator(color: AppGlassColors.accent),
        ),
      );
    }
    if (_selectedHubIds.isEmpty) {
      return const AppGlassSurface(
        padding: EdgeInsets.all(14),
        radius: 18,
        child: Text(
          'Select hubs to choose team assignments.',
          style: TextStyle(color: AppGlassColors.inkMuted),
        ),
      );
    }

    final selectedTeams = availableTeams
        .where((team) => _selectedHubIds.contains(team.hubId))
        .toList();
    if (selectedTeams.isEmpty) {
      return const AppGlassSurface(
        padding: EdgeInsets.all(14),
        radius: 18,
        child: Text(
          'No teams available for the selected hubs.',
          style: TextStyle(color: AppGlassColors.inkMuted),
        ),
      );
    }

    return AppGlassSurface(
      padding: const EdgeInsets.symmetric(vertical: 6),
      radius: 20,
      child: Column(
        children: [
          for (final team in selectedTeams)
            GlassCheckTile(
              leading: EntityAvatar(
                name: team.name,
                imageUrl: team.logoUrl,
                iconName: team.iconName,
                fallbackIcon: Icons.groups_2_outlined,
                size: 34,
                color: AppGlassColors.accent,
              ),
              title: team.name,
              subtitle: _teamMeta(team, _allHubs),
              value: _selectedTeamIds.contains(team.id),
              onChanged: (checked) {
                setState(() {
                  if (checked == true) {
                    _selectedTeamIds.add(team.id);
                  } else {
                    _selectedTeamIds.remove(team.id);
                  }
                });
              },
            ),
        ],
      ),
    );
  }

  String _leagueName(String leagueId) {
    return _leagues
        .firstWhere(
          (league) => league.id == leagueId,
          orElse: () => League(
            id: leagueId,
            orgId: '',
            name: 'League',
            abbreviation: '',
            createdAt: DateTime.now(),
          ),
        )
        .name;
  }

  String _roleLabel(UserRole role) => switch (role) {
        UserRole.platformOwner => 'Platform Owner',
        UserRole.superAdmin => 'Admin',
        UserRole.managerAdmin => 'Manager',
        UserRole.staff => 'Staff',
      };

  String _roleDescription(UserRole role) => switch (role) {
        UserRole.platformOwner => 'Controls the platform across organizations',
        UserRole.superAdmin => 'Manages the organization and existing leagues',
        UserRole.managerAdmin => 'Manages assigned hubs, teams, and staff',
        UserRole.staff => 'Views and participates in assigned hubs and teams',
      };
}

class _HeaderInviteButton extends StatelessWidget {
  final int count;
  final VoidCallback onTap;

  const _HeaderInviteButton({
    required this.count,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        AppGlassSurface(
          onTap: onTap,
          width: 40,
          height: 40,
          padding: EdgeInsets.zero,
          radius: 20,
          child: const Icon(
            Icons.mail_outline,
            color: AppGlassColors.ink,
            size: 20,
          ),
        ),
        Positioned(
          right: -2,
          top: -2,
          child: Container(
            height: 17,
            constraints: const BoxConstraints(minWidth: 17),
            padding: const EdgeInsets.symmetric(horizontal: 4),
            alignment: Alignment.center,
            decoration: const BoxDecoration(
              color: AppGlassColors.rose,
              shape: BoxShape.circle,
            ),
            child: Text(
              count > 9 ? '9+' : '$count',
              style: const TextStyle(
                color: AppGlassColors.ink,
                fontSize: 9,
                fontWeight: FontWeight.w800,
                height: 1,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _GlassInviteButton extends StatelessWidget {
  final VoidCallback onTap;

  const _GlassInviteButton({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return AppGlassSurface(
      onTap: onTap,
      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
      radius: 24,
      child: const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.person_add_outlined, color: AppGlassColors.accent, size: 21),
          SizedBox(width: 10),
          Text(
            'Invite User',
            style: TextStyle(
              color: AppGlassColors.ink,
              fontWeight: FontWeight.w800,
              fontSize: 14,
            ),
          ),
        ],
      ),
    );
  }
}

class _GlassFilterChip extends StatelessWidget {
  final Widget label;
  final bool selected;
  final VoidCallback onSelected;

  const _GlassFilterChip({
    super.key,
    required this.label,
    required this.selected,
    required this.onSelected,
  });

  @override
  Widget build(BuildContext context) {
    return AppGlassSurface(
      onTap: onSelected,
      height: 40,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      radius: 20,
      settings: selected
          ? const LiquidGlassSettings(
              thickness: 38,
              blur: 7,
              glassColor: AppGlassColors.filterSelection,
              lightIntensity: 1.25,
              saturation: 1.2,
              refractiveIndex: 1.18,
              chromaticAberration: 0.18,
            )
          : null,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (selected) ...[
            const Icon(Icons.check, color: AppGlassColors.accent, size: 16),
            const SizedBox(width: 7),
          ],
          DefaultTextStyle(
            style: TextStyle(
              color: selected ? AppGlassColors.accent : AppGlassColors.inkMuted,
              fontWeight: selected ? FontWeight.w800 : FontWeight.w700,
              fontSize: 13,
            ),
            child: label,
          ),
        ],
      ),
    );
  }
}

class _GlassDivider extends StatelessWidget {
  const _GlassDivider();

  @override
  Widget build(BuildContext context) {
    return Divider(height: 1, color: Colors.white.withValues(alpha: 0.1));
  }
}

String _teamMeta(Team team, List<Hub> allHubs) {
  final hub = allHubs.cast<Hub?>().firstWhere(
        (hub) => hub?.id == team.hubId,
        orElse: () => null,
      );
  final details = [
    hub?.name,
    team.ageGroup,
    team.division,
  ].where((value) => value != null && value.isNotEmpty).cast<String>();
  return details.join(' · ');
}
