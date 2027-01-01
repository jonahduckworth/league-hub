import { httpsCallable } from "firebase/functions";
import { functions } from "./firebase";

export type CallableName =
  | "ensurePortalAccountSignup"
  | "openPortalSession"
  | "acceptPortalMembership"
  | "infoCentreList"
  | "infoCentreUpsert"
  | "infoCentreReveal"
  | "adminGetOverview"
  | "adminCreateInvitation"
  | "adminExpireInvitation"
  | "adminResendInvitation"
  | "adminResendExpiredInvitations"
  | "adminUpdateUserAccess"
  | "adminUpsertLeague"
  | "adminDeleteLeague"
  | "adminUpsertHub"
  | "adminDeleteHub"
  | "adminUpsertTeam"
  | "adminDeleteTeam"
  | "adminCreateAnnouncement"
  | "adminUpdateAnnouncement"
  | "adminDeleteAnnouncement"
  | "adminCreatePolicy"
  | "adminFinalizePolicyUpload"
  | "adminUpdatePolicy"
  | "adminAddPolicyVersion"
  | "adminDeletePolicy"
  | "adminPreviewChatRoomSetup"
  | "adminProvisionChatRooms"
  | "adminUpdateChatRoom"
  | "adminArchiveChatRoom"
  | "adminDeleteMessage"
  | "adminSyncSchedule"
  | "adminUpdateScheduleIntegration"
  | "adminUpdateEventRoomAudience"
  | "adminUpdateChatRoomAdditionalMembers"
  | "adminCreateParticipantGroupRoom"
  | "adminUpdateParticipantGroupRoomMembers"
  | "createMultiTeamEventRoom";

export async function callAdmin<T = unknown>(name: CallableName, data: Record<string, unknown>): Promise<T> {
  if (!functions) {
    throw new Error("Firebase Functions are not configured for this environment.");
  }
  // Paced JPHL reads can outlast the SDK default. Allow the 540 s server limit plus transit.
  const pacedSync = name === "adminSyncSchedule" && data.orgId === "JMl7VkKm9tAADBaxxdiI";
  const callable = httpsCallable<Record<string, unknown>, T>(
    functions,
    name,
    pacedSync ? { timeout: 550_000 } : undefined
  );
  const result = await callable(data);
  return result.data;
}
