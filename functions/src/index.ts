/**
 * Cloud Functions for League Hub – Push Notifications
 *
 * Triggers on Firestore writes and sends FCM notifications to relevant users.
 * Each user stores their FCM tokens in /users/{uid}/fcmTokens.
 */

export {
  onAnnouncementCreated,
  onAnnouncementEmailCreated,
} from "./notifications/announcements";
export {
  onMessageCreated,
  onMessagePreviewCreated,
} from "./notifications/messages";
export { onPolicyCreated } from "./notifications/policies";
export { onTeamUpdated } from "./notifications/teams";
export {
  onInvitationCreated,
  onInvitationEmailCreated,
  onUserCreatedFromInvitation,
} from "./notifications/invitations";
export { onUserRoleChanged } from "./notifications/roleChanges";
export {
  adminGetOverview,
  adminCreateInvitation,
  adminExpireInvitation,
  adminResendInvitation,
  adminResendExpiredInvitations,
  adminUpdateUserAccess,
  adminUpsertLeague,
  adminDeleteLeague,
  adminUpsertHub,
  adminDeleteHub,
  adminUpsertTeam,
  adminDeleteTeam,
  adminCreateAnnouncement,
  adminUpdateAnnouncement,
  adminDeleteAnnouncement,
  adminCreatePolicy,
  adminFinalizePolicyUpload,
  adminUpdatePolicy,
  adminAddPolicyVersion,
  adminDeletePolicy,
  adminPreviewChatRoomSetup,
  adminProvisionChatRooms,
  adminUpdateChatRoom,
  adminArchiveChatRoom,
  adminDeleteMessage,
  adminSyncSchedule,
  adminUpdateScheduleIntegration,
} from "./admin";
export { syncRampSchedules } from "./schedule/rampSync";
export { syncRefBuddyPortalSchedules } from "./schedule/refBuddyScheduleSync";
export { submitLandingContact } from "./landingContact";
export { deleteOwnAccount, onAccountCredentialDeletionPending } from "./accountDeletion";
export { onMessageReportCreated } from "./messageReports";
export {
  adminUpdateChatRoomAdditionalMembers,
  adminUpdateEventRoomAudience,
  createMultiTeamEventRoom,
} from "./multiTeamEventRooms";
export {
  adminCreateParticipantGroupRoom,
  adminUpdateParticipantGroupRoomMembers,
} from "./participantGroupRooms";
export {
  onHubStructureWritten,
  onStructureChatRoomCreated,
  onTeamStructureWritten,
} from "./structureChatRooms";
export {infoCentreList, infoCentreUpsert, infoCentreReveal} from "./infoCentre";
export {acceptPortalMembership, ensurePortalAccountSignup, openPortalSession} from "./portalMembership";
