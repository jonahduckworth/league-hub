import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/design_system.dart';
import '../core/utils.dart';
import '../models/app_user.dart';
import '../models/chat_room.dart';
import '../models/message.dart';
import '../models/message_reaction.dart';
import '../providers/auth_provider.dart';
import '../providers/data_providers.dart';
import '../services/authorized_firestore_service.dart';
import '../services/firestore_service.dart';
import '../services/storage_service.dart';
import '../widgets/app_glass.dart';
import '../widgets/app_shell_header.dart';
import '../widgets/app_shell_scaffold.dart';
import '../widgets/chat_bubble.dart';
import '../widgets/chat_room_avatar.dart';
import '../widgets/confirmation_dialog.dart';
import '../widgets/empty_state.dart';
import 'chat_list_screen.dart';

class ChatConversationScreen extends ConsumerStatefulWidget {
  final String roomId;

  const ChatConversationScreen({super.key, required this.roomId});

  @override
  ConsumerState<ChatConversationScreen> createState() =>
      _ChatConversationScreenState();
}

class _ChatConversationScreenState
    extends ConsumerState<ChatConversationScreen> {
  static const double _inputBarHeight = 56;
  static const double _editBannerHeight = 52;

  final _messageController = TextEditingController();
  final _scrollController = ScrollController();
  bool _isSending = false;
  Timer? _typingTimer;

  /// When non-null, the user is editing an existing message instead of composing.
  String? _editingMessageId;

  // Cached values for use in dispose() — ref is invalid after unmount.
  String? _cachedOrgId;
  String? _cachedUserId;
  FirestoreService? _cachedFirestoreService;

  @override
  void initState() {
    super.initState();
    // Mark messages as read when opening the conversation.
    WidgetsBinding.instance.addPostFrameCallback((_) => _markAsRead());
    _messageController.addListener(_onTextChanged);
  }

  @override
  void dispose() {
    _messageController.removeListener(_onTextChanged);
    _messageController.dispose();
    _scrollController.dispose();
    _typingTimer?.cancel();
    // Clear typing indicator when leaving.
    _clearTyping();
    super.dispose();
  }

  // ---------------------------------------------------------------------------
  // Read receipts
  // ---------------------------------------------------------------------------

  Future<void> _markAsRead() async {
    if (!mounted) return;
    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    final room = ref.read(chatRoomProvider(widget.roomId)).valueOrNull;
    if (orgId == null || currentUser == null || room == null) return;
    if ((room.type == ChatRoomType.direct || room.isParticipantGroupRoom) &&
        !ref.read(permissionServiceProvider).canViewChatRoom(currentUser, room)) {
      return;
    }
    try {
      await ref
          .read(authorizedFirestoreServiceProvider)
          .markMessagesAsRead(currentUser, orgId, widget.roomId);
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Typing indicator
  // ---------------------------------------------------------------------------

  void _onTextChanged() {
    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final user = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || user == null) return;

    if (_messageController.text.isNotEmpty) {
      ref
          .read(authorizedFirestoreServiceProvider)
          .setTyping(user, orgId, widget.roomId);
      _typingTimer?.cancel();
      _typingTimer = Timer(const Duration(seconds: 4), _clearTyping);
    } else {
      _clearTyping();
    }
  }

  void _clearTyping() {
    // Use cached values so this is safe to call from dispose() where ref is
    // already invalidated by Riverpod's unmount sequence.
    final orgId = _cachedOrgId;
    final userId = _cachedUserId;
    final db = _cachedFirestoreService;
    if (orgId == null || userId == null || db == null) return;
    db.clearTyping(orgId, widget.roomId, userId);
  }

  // ---------------------------------------------------------------------------
  // Scroll
  // ---------------------------------------------------------------------------

  void _scrollToBottom() {
    if (_scrollController.hasClients) {
      final target = _scrollController.position.maxScrollExtent;
      if (MediaQuery.maybeDisableAnimationsOf(context) ?? false) {
        _scrollController.jumpTo(target);
        return;
      }
      _scrollController.animateTo(
        target,
        duration: AppMotion.standard,
        curve: AppMotion.enter,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Send / Edit / Delete
  // ---------------------------------------------------------------------------

  Future<void> _sendMessage() async {
    final text = _messageController.text.trim();
    if (text.isEmpty || _isSending) return;

    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || currentUser == null) return;
    if (!await _ensureCommunityGuidelinesAccepted(currentUser)) return;

    setState(() => _isSending = true);
    _messageController.clear();
    _clearTyping();

    try {
      if (_editingMessageId != null) {
        await ref.read(authorizedFirestoreServiceProvider).updateMessage(
              currentUser,
              orgId,
              widget.roomId,
              _editingMessageId!,
              text,
              senderId: currentUser.id,
            );
        setState(() => _editingMessageId = null);
      } else {
        // Use authorized service for sendMessage
        await ref.read(authorizedFirestoreServiceProvider).sendMessage(
              currentUser,
              orgId,
              widget.roomId,
              text: text,
            );
        WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());
      }
    } on PermissionDeniedException {
      if (mounted) {
        AppUtils.showErrorSnackBar(
            context, 'You do not have permission to send messages');
      }
    } catch (e) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Failed to send: $e');
      }
    } finally {
      if (mounted) setState(() => _isSending = false);
    }
  }

  void _startEditing(Message message) {
    setState(() {
      _editingMessageId = message.id;
      _messageController.text = message.text ?? '';
    });
  }

  void _cancelEditing() {
    setState(() {
      _editingMessageId = null;
      _messageController.clear();
    });
  }

  Future<void> _deleteMessage(Message message) async {
    final confirmed = await showConfirmationDialog(
      context,
      title: 'Delete message',
      message: 'This message will be removed for everyone.',
      confirmLabel: 'Delete',
      confirmColor: AppGlassColors.rose,
    );
    if (confirmed != true) return;

    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || currentUser == null) return;

    try {
      await ref.read(authorizedFirestoreServiceProvider).deleteMessage(
            currentUser,
            orgId,
            widget.roomId,
            message.id,
            senderId: message.senderId,
          );
    } on PermissionDeniedException {
      if (mounted) {
        AppUtils.showErrorSnackBar(
            context, 'You can only delete your own messages');
      }
    } catch (e) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Failed to delete: $e');
      }
    }
  }

  Future<void> _toggleMessageReaction(
    Message message,
    MessageReaction reaction,
  ) async {
    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || currentUser == null) return;
    if (!await _ensureCommunityGuidelinesAccepted(currentUser)) return;

    try {
      await ref.read(authorizedFirestoreServiceProvider).toggleMessageReaction(
            currentUser,
            orgId,
            widget.roomId,
            message.id,
            reaction,
          );
    } on PermissionDeniedException {
      if (mounted) {
        AppUtils.showErrorSnackBar(
          context,
          'You do not have permission to react in this room',
        );
      }
    } catch (_) {
      if (mounted) {
        AppUtils.showErrorSnackBar(
          context,
          'Could not update the reaction. Try again.',
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Media picker
  // ---------------------------------------------------------------------------

  Future<void> _pickAndSendImage() async {
    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || currentUser == null) return;
    if (!await _ensureCommunityGuidelinesAccepted(currentUser)) return;

    try {
      final picker = ImagePicker();
      final picked = await picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 1200,
        imageQuality: 80,
      );
      if (picked == null) return;

      setState(() => _isSending = true);

      // Upload to Firebase Storage and get the download URL.
      final storagePath =
          'orgs/$orgId/chat/${widget.roomId}/attachments/${currentUser.id}/${DateTime.now().millisecondsSinceEpoch}_${picked.name}';
      final storage = StorageService();
      final downloadUrl = await storage.uploadFile(
        file: File(picked.path),
        path: storagePath,
      );

      await ref.read(authorizedFirestoreServiceProvider).sendMediaMessage(
            currentUser,
            orgId,
            widget.roomId,
            mediaUrl: downloadUrl,
            mediaType: 'image/${picked.name.split('.').last}',
          );
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());
    } catch (e) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Failed to send image: $e');
      }
    } finally {
      if (mounted) setState(() => _isSending = false);
    }
  }

  Future<bool> _ensureCommunityGuidelinesAccepted(AppUser currentUser) async {
    if (currentUser.hasAcceptedCommunityGuidelines) return true;
    final accepted = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Community guidelines'),
        content: const Text(
          'Keep team communication respectful and safe. Harassment, hate, '
          'sexual content, threats, spam, and unlawful or harmful material '
          'are not allowed. Messages can be reported, and serious or repeated '
          'violations may result in access being removed.',
        ),
        actions: [
          TextButton(
            onPressed: () => launchUrl(
              Uri.parse('https://leaguehub.ca/terms'),
              mode: LaunchMode.externalApplication,
            ),
            child: const Text('Read Terms'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('I agree'),
          ),
        ],
      ),
    );
    if (accepted != true || !mounted) return false;
    try {
      await ref
          .read(authorizedFirestoreServiceProvider)
          .updateOwnSafetySettings(currentUser, {
        'hasAcceptedCommunityGuidelines': true,
        'blockedUserIds': currentUser.blockedUserIds,
      });
      ref.invalidate(currentUserProvider);
      return true;
    } catch (_) {
      if (mounted) {
        AppUtils.showErrorSnackBar(
          context,
          'Unable to save your agreement. Please try again.',
        );
      }
      return false;
    }
  }

  Future<void> _reportMessage(
    Message message, {
    required bool reportUser,
  }) async {
    final reason = await _showReportDialog(reportUser: reportUser);
    if (reason == null || !mounted) return;
    final orgId = ref.read(organizationProvider).valueOrNull?.id;
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (orgId == null || currentUser == null) return;
    try {
      await ref.read(authorizedFirestoreServiceProvider).reportMessage(
            currentUser,
            orgId,
            widget.roomId,
            message,
            reason: reason.reason,
            details: '${reportUser ? 'User report' : 'Message report'}: '
                '${reason.details}',
          );
      if (mounted) {
        AppUtils.showSuccessSnackBar(
          context,
          reportUser
              ? 'User reported. Our safety team will review it.'
              : 'Message reported. Our safety team will review it.',
        );
      }
    } catch (_) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Unable to submit the report');
      }
    }
  }

  Future<_SafetyReport?> _showReportDialog({required bool reportUser}) async {
    const reasons = [
      'Harassment or bullying',
      'Hateful or abusive content',
      'Sexual or inappropriate content',
      'Spam or misleading content',
      'Safety concern',
      'Other',
    ];
    var selected = reasons.first;
    final detailsController = TextEditingController();
    final result = await showDialog<_SafetyReport>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setState) => AlertDialog(
          title: Text(reportUser ? 'Report user' : 'Report message'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButtonFormField<String>(
                  initialValue: selected,
                  decoration: const InputDecoration(labelText: 'Reason'),
                  items: reasons
                      .map((reason) => DropdownMenuItem(
                            value: reason,
                            child: Text(reason),
                          ))
                      .toList(),
                  onChanged: (value) {
                    if (value != null) setState(() => selected = value);
                  },
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: detailsController,
                  maxLength: 450,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'Details (optional)',
                    hintText: 'Tell us what happened',
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(
                dialogContext,
                _SafetyReport(selected, detailsController.text.trim()),
              ),
              child: const Text('Submit report'),
            ),
          ],
        ),
      ),
    );
    detailsController.dispose();
    return result;
  }

  Future<void> _blockUser(Message message) async {
    final currentUser = ref.read(currentUserProvider).valueOrNull;
    if (currentUser == null || currentUser.id == message.senderId) return;
    final confirmed = await showConfirmationDialog(
      context,
      title: 'Block ${message.senderName}?',
      message:
          'Messages from this person will be hidden for you. You can contact support to unblock them.',
      confirmLabel: 'Block user',
      confirmColor: AppGlassColors.rose,
    );
    if (confirmed != true) return;
    try {
      final blocked =
          {...currentUser.blockedUserIds, message.senderId}.toList();
      await ref
          .read(authorizedFirestoreServiceProvider)
          .updateOwnSafetySettings(currentUser, {
        'blockedUserIds': blocked,
        'hasAcceptedCommunityGuidelines':
            currentUser.hasAcceptedCommunityGuidelines,
      });
      ref.invalidate(currentUserProvider);
      if (mounted) {
        AppUtils.showSuccessSnackBar(
          context,
          '${message.senderName} has been blocked',
        );
      }
    } catch (_) {
      if (mounted) {
        AppUtils.showErrorSnackBar(context, 'Unable to block this user');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Build
  // ---------------------------------------------------------------------------

  @override
  Widget build(BuildContext context) {
    final roomAsync = ref.watch(chatRoomProvider(widget.roomId));
    final currentUser = ref.watch(currentUserProvider).valueOrNull;
    final room = roomAsync.valueOrNull;

    // Resolve room membership before opening message or typing listeners.
    // Admin metadata access does not grant access to a private conversation.
    if (roomAsync.isLoading || currentUser == null) {
      return const AppShellScaffold(
        header: AppShellHeader(
          title: 'Chat',
          showBackButton: true,
          backFallbackLocation: '/chat',
        ),
        child: Center(child: CircularProgressIndicator()),
      );
    }
    final privateRoomDenied = room != null &&
        (room.type == ChatRoomType.direct || room.isParticipantGroupRoom) &&
        !ref.read(permissionServiceProvider).canViewChatRoom(currentUser, room);
    if (room == null || privateRoomDenied) {
      return AppShellScaffold(
        header: const AppShellHeader(
          title: 'Conversation unavailable',
          showBackButton: true,
          backFallbackLocation: '/chat',
        ),
        child: EmptyState(
          icon: Icons.lock_outline,
          title: privateRoomDenied
              ? 'This conversation is private'
              : 'Conversation unavailable',
          subtitle: privateRoomDenied
              ? 'You can only open private conversations you are part of.'
              : 'This conversation could not be opened. Please return to Chats and try again.',
        ),
      );
    }
    final messagesAsync = ref.watch(messagesProvider(widget.roomId));
    final users = ref.watch(orgUsersProvider).valueOrNull ?? [];
    final typingUsers =
        ref.watch(typingUsersProvider(widget.roomId)).valueOrNull ?? [];

    // Keep cached copies up-to-date so dispose() can clear typing without ref.
    // Only cache firestoreService when orgId and userId are available to avoid
    // triggering Firebase initialisation in test environments.
    _cachedOrgId = ref.read(organizationProvider).valueOrNull?.id;
    _cachedUserId = currentUser.id;
    if (_cachedOrgId != null && _cachedUserId != null) {
      _cachedFirestoreService = ref.read(firestoreServiceProvider);
    }

    // Auto-scroll and mark-as-read when new messages arrive.
    ref.listen<AsyncValue<List<Message>>>(
      messagesProvider(widget.roomId),
      (prev, next) {
        final prevCount = prev?.valueOrNull?.length ?? 0;
        final nextCount = next.valueOrNull?.length ?? 0;
        if (nextCount > prevCount) {
          WidgetsBinding.instance
              .addPostFrameCallback((_) => _scrollToBottom());
          _markAsRead();
        }
      },
    );

    final roomName = chatRoomDisplayName(room, currentUser, users);
    final isDirectMessage = room.type == ChatRoomType.direct;
    final members = chatRoomMembers(room, users);
    final participantCount =
        members.isNotEmpty ? members.length : room.participants.length;
    final roomSubtitle = isDirectMessage
        ? 'Direct Message'
        : participantCount > 0
            ? '$participantCount member${participantCount == 1 ? '' : 's'}'
            : null;

    final topContentPadding = appShellTopPadding(context);
    final keyboardInset = MediaQuery.viewInsetsOf(context).bottom;
    final composerBottomInset = keyboardInset > 0
        ? keyboardInset + 8
        : appShellBottomPadding(context, extra: 8);
    final composerHeight =
        _inputBarHeight + (_editingMessageId != null ? _editBannerHeight : 0);
    final messagesBottomPadding = composerBottomInset + composerHeight + 12;

    return AppShellScaffold(
      pinHeader: true,
      header: AppShellHeader(
        title: roomName,
        showBackButton: true,
        backFallbackLocation: '/chat',
        content: _ConversationHeaderContent(
          room: room,
          roomName: roomName,
          roomSubtitle:
              typingUsers.isNotEmpty ? _typingLabel(typingUsers) : roomSubtitle,
          currentUser: currentUser,
          users: users,
          onInfo: () => context.push('/chat/${widget.roomId}/info'),
        ),
      ),
      child: Stack(
        children: [
          Positioned.fill(
            child: messagesAsync.when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (e, _) => Center(
                      child: Text(
                        'Error loading messages: $e',
                        style: const TextStyle(color: AppGlassColors.rose),
                      ),
                    ),
                data: (messages) {
                  if (messages.isEmpty) {
                    return Padding(
                      padding: EdgeInsets.only(
                        top: topContentPadding,
                        bottom: messagesBottomPadding,
                      ),
                      child: const EmptyState(
                        icon: Icons.chat_bubble_outline,
                        title: 'No messages yet',
                        subtitle: 'Be the first to say something!',
                      ),
                    );
                  }

                  final items = _buildMessageItems(
                    messages,
                    currentUser.id,
                    users,
                  );

                  return ListView.builder(
                    controller: _scrollController,
                    padding: EdgeInsets.fromLTRB(
                      0,
                      topContentPadding,
                      0,
                      messagesBottomPadding,
                    ),
                    itemCount: items.length,
                    itemBuilder: (context, index) => items[index],
                  );
                }),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: composerBottomInset,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (_editingMessageId != null) _buildEditBanner(),
                _buildInputBar(),
              ],
            ),
          ),
        ],
      ),
    );
  }

  String _typingLabel(List<String> names) {
    if (names.length == 1) return '${names.first} is typing...';
    if (names.length == 2) return '${names[0]} and ${names[1]} are typing...';
    return '${names.first} and ${names.length - 1} others are typing...';
  }

  List<Widget> _buildMessageItems(
    List<Message> messages,
    String? currentUserId,
    List<AppUser> users,
  ) {
    final List<Widget> items = [];
    DateTime? lastDate;

    for (final message in messages) {
      final msgDate = DateTime(
        message.createdAt.year,
        message.createdAt.month,
        message.createdAt.day,
      );

      if (lastDate == null || msgDate != lastDate) {
        items.add(_DateDivider(date: message.createdAt));
        lastDate = msgDate;
      }

      final isSelf = message.senderId == currentUserId;
      items.add(ChatBubble(
        message: message,
        isSelf: isSelf,
        onEdit:
            isSelf && !message.deleted ? () => _startEditing(message) : null,
        onDelete:
            isSelf && !message.deleted ? () => _deleteMessage(message) : null,
        onReportMessage: !isSelf && !message.deleted
            ? () => _reportMessage(message, reportUser: false)
            : null,
        onReportUser: !isSelf && !message.deleted
            ? () => _reportMessage(message, reportUser: true)
            : null,
        onBlockUser:
            !isSelf && !message.deleted ? () => _blockUser(message) : null,
        currentUserId: currentUserId,
        users: users,
        onToggleReaction: !message.deleted
            ? (reaction) => _toggleMessageReaction(message, reaction)
            : null,
      ));
    }

    return items;
  }

  Widget _buildEditBanner() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: AppGlassSurface(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        radius: 18,
        child: Row(
          children: [
            const Icon(Icons.edit, size: 16, color: AppGlassColors.gold),
            const SizedBox(width: 8),
            const Expanded(
              child: Text(
                'Editing message',
                style: TextStyle(
                  fontSize: 13,
                  color: AppGlassColors.ink,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            GestureDetector(
              onTap: _cancelEditing,
              child: const Icon(
                Icons.close,
                size: 18,
                color: AppGlassColors.inkMuted,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildInputBar() {
    return Padding(
      padding: const EdgeInsets.only(left: 12, right: 12, top: 8),
      child: Row(
        children: [
          AppGlassSurface(
            width: 44,
            height: 44,
            padding: EdgeInsets.zero,
            radius: 22,
            onTap: _isSending ? null : _pickAndSendImage,
            child: const Tooltip(
              message: 'Send image',
              child: Icon(
                Icons.image_outlined,
                color: AppGlassColors.inkSecondary,
                size: 20,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: AppGlassSurface(
              padding: EdgeInsets.zero,
              radius: 24,
              child: Theme(
                data: Theme.of(context).copyWith(
                  inputDecorationTheme: const InputDecorationTheme(
                    filled: false,
                    fillColor: Colors.transparent,
                  ),
                  textSelectionTheme: const TextSelectionThemeData(
                    cursorColor: AppGlassColors.accent,
                    selectionColor: AppGlassColors.selection,
                    selectionHandleColor: AppGlassColors.accent,
                  ),
                ),
                child: TextField(
                  controller: _messageController,
                  cursorColor: AppGlassColors.accent,
                  minLines: 1,
                  maxLines: 4,
                  style: const TextStyle(
                    color: AppGlassColors.ink,
                    fontSize: 15,
                    fontWeight: FontWeight.w600,
                  ),
                  decoration: InputDecoration(
                    hintText: _editingMessageId != null
                        ? 'Edit your message...'
                        : 'Type a message...',
                    contentPadding: const EdgeInsets.symmetric(
                        horizontal: 16, vertical: 13),
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    filled: false,
                    fillColor: Colors.transparent,
                    hintStyle: const TextStyle(
                      color: AppGlassColors.inkMuted,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  textInputAction: TextInputAction.send,
                  onSubmitted: (_) => _sendMessage(),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),
          AppGlassSurface(
            width: 48,
            height: 48,
            padding: EdgeInsets.zero,
            radius: 24,
            onTap: _isSending ? null : _sendMessage,
            child: Center(
              child: _isSending
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(
                        color: AppGlassColors.ink,
                        strokeWidth: 2,
                      ),
                    )
                  : Icon(
                      _editingMessageId != null ? Icons.check : Icons.send,
                      color: _editingMessageId != null
                          ? AppGlassColors.gold
                          : AppGlassColors.accent,
                      size: 21,
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SafetyReport {
  final String reason;
  final String details;

  const _SafetyReport(this.reason, this.details);
}

class _ConversationHeaderContent extends StatelessWidget {
  final ChatRoom? room;
  final String roomName;
  final String? roomSubtitle;
  final AppUser? currentUser;
  final List<AppUser> users;
  final VoidCallback onInfo;

  const _ConversationHeaderContent({
    required this.room,
    required this.roomName,
    required this.roomSubtitle,
    required this.currentUser,
    required this.users,
    required this.onInfo,
  });

  @override
  Widget build(BuildContext context) {
    final directPeer =
        room == null ? null : directMessagePeer(room!, currentUser, users);

    return Row(
      children: [
        AppGlassSurface(
          width: 44,
          height: 44,
          padding: EdgeInsets.zero,
          radius: 22,
          onTap: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/chat');
            }
          },
          child: const Icon(
            Icons.arrow_back_ios_new,
            color: AppGlassColors.ink,
            size: 18,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: AppGlassSurface(
            height: 48,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            radius: 24,
            child: Row(
              children: [
                if (room != null) ...[
                  ChatRoomAvatar(
                    room: room!,
                    displayName: roomName,
                    directMessagePeer: directPeer,
                    size: 34,
                    borderRadius: 12,
                    iconSize: 17,
                  ),
                  const SizedBox(width: 10),
                ],
                Expanded(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        roomName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: AppGlassColors.ink,
                          fontSize: 14,
                          fontWeight: FontWeight.w800,
                          height: 1.05,
                        ),
                      ),
                      if (roomSubtitle != null) ...[
                        const SizedBox(height: 3),
                        Text(
                          roomSubtitle!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: AppGlassColors.inkMuted,
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                            height: 1.05,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(width: 10),
        AppGlassSurface(
          width: 44,
          height: 44,
          padding: EdgeInsets.zero,
          radius: 22,
          onTap: onInfo,
          child: const Icon(
            Icons.info_outline,
            color: AppGlassColors.ink,
            size: 21,
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Date divider widget
// ---------------------------------------------------------------------------

class _DateDivider extends StatelessWidget {
  final DateTime date;
  const _DateDivider({required this.date});

  String _label() {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final yesterday = today.subtract(const Duration(days: 1));
    final d = DateTime(date.year, date.month, date.day);
    if (d == today) return 'Today';
    if (d == yesterday) return 'Yesterday';
    return DateFormat('MMMM d, yyyy').format(date);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          const Expanded(
              child: Divider(color: AppGlassColors.border, endIndent: 12)),
          AppGlassSurface(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            radius: 14,
            child: Text(
              _label(),
              style: const TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w600,
                color: AppGlassColors.inkSecondary,
              ),
            ),
          ),
          const Expanded(
              child: Divider(color: AppGlassColors.border, indent: 12)),
        ],
      ),
    );
  }
}
