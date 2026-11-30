import {getAuth, UserRecord} from "firebase-admin/auth";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {defineBoolean} from "firebase-functions/params";
import {CallableRequest, HttpsError, onCall} from "firebase-functions/v2/https";
import {isMissingAuthUserError} from "./accountDeletionLogic";
import {db} from "./helpers";
import {
  normalizeInvitationProfileTitle,
  normalizeInvitationRecipient,
  normalizeInvitationToken,
} from "./invitationEmailLogic";
import {isPortalOrgId, portalProfileId, PortalOrgId} from "./portalActor";
import {refBuddyPortalOrganizations} from "./schedule/refBuddyPortalScope";

const sharedAccounts = defineBoolean("PORTAL_SHARED_ACCOUNTS_ENABLED", {default: false});
const runtime = {region: "us-central1" as const};
const validId = /^[A-Za-z0-9_-]{1,128}$/;
const portalRoles = ["superAdmin", "managerAdmin", "staff"];

function inputId(value: unknown): string {
  if (typeof value !== "string" || !validId.test(value)) {
    throw new HttpsError("invalid-argument", "Enter a valid invitation or league.");
  }
  return value;
}

function denyInvitation(): never {
  throw new HttpsError("permission-denied", "This invitation is unavailable for this account.");
}

function denyPortal(): never {
  throw new HttpsError("permission-denied", "This account does not have access to this portal.");
}

function inactiveAccount(): never {
  throw new HttpsError("failed-precondition", "This account is unavailable.");
}

export function isBoundPortalProfile(
  uid: string, orgId: string, profile: FirebaseFirestore.DocumentData | undefined,
): boolean {
  return Boolean(profile && profile.isActive === true && profile.orgId === orgId &&
    isPortalOrgId(orgId) && profile.id === portalProfileId(uid, orgId) &&
    profile.portalIdentityUid === uid && portalRoles.includes(profile.role));
}

function exactPortalOrganization(orgId: string, organization: FirebaseFirestore.DocumentData | undefined): boolean {
  return isPortalOrgId(orgId) &&
    organization?.id === orgId && organization.portalBrand === refBuddyPortalOrganizations[orgId];
}

function dateMs(value: unknown): number {
  return value instanceof Timestamp ? value.toMillis() : Number.NEGATIVE_INFINITY;
}

function inviteScopes(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !validId.test(id))) {
    return denyInvitation();
  }
  return [...new Set<string>(value)];
}

function inviteRoleAllowed(
  inviter: FirebaseFirestore.DocumentData | undefined, orgId: string, invite: FirebaseFirestore.DocumentData,
): boolean {
  if (!inviter || inviter.isActive !== true || !portalRoles.includes(invite.role)) return false;
  if (inviter.role === "platformOwner") return true;
  if (inviter.orgId !== orgId) return false;
  if (inviter.role === "superAdmin") return invite.role !== "superAdmin";
  return inviter.role === "managerAdmin" && invite.role === "staff" &&
    inviteScopes(invite.hubIds).length > 0 &&
    ["leagueIds", "hubIds", "teamIds"].every((key) => {
      const assigned = inviter[key];
      return Array.isArray(assigned) && inviteScopes(invite[key]).every((id) => assigned.includes(id));
    });
}

async function currentIdentity(request: CallableRequest): Promise<UserRecord> {
  if (!sharedAccounts.value()) {
    throw new HttpsError("failed-precondition", "Shared portal accounts are not enabled.");
  }
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in to your League Hub account.");
  const record = await getAuth().getUser(uid).catch((error: unknown) => {
    if (isMissingAuthUserError(error)) return inactiveAccount();
    throw error;
  });
  if (record.disabled || !normalizeInvitationRecipient(record.email)) return inactiveAccount();
  if (!isCurrentPortalCredential(request.auth!.token, record.tokensValidAfterTime)) {
    throw new HttpsError("unauthenticated", "Sign in again to continue.");
  }
  return record;
}

export function portalAccountOperation(uid: string): FirebaseFirestore.DocumentReference {
  return db.collection("_portalAccountOperations").doc(uid);
}

export function credentialTimeForPortalSession(token: NonNullable<CallableRequest["auth"]>["token"]): number {
  const scoped = "portalOrgId" in token || "portalProfileId" in token;
  const value = scoped ? token.portalCredentialAuthTime :
    token.firebase?.sign_in_provider === "password" ? token.auth_time : undefined;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function isCurrentPortalCredential(
  token: NonNullable<CallableRequest["auth"]>["token"], tokensValidAfterTime?: string,
): boolean {
  const authenticatedAt = credentialTimeForPortalSession(token);
  if (authenticatedAt === 0) return false;
  if (!tokensValidAfterTime) return true;
  const validAfter = Date.parse(tokensValidAfterTime);
  return Number.isFinite(validAfter) && authenticatedAt >= validAfter / 1000;
}

async function scopedToken(
  uid: string, orgId: PortalOrgId, request: CallableRequest,
): Promise<{customToken: string}> {
  const profileId = portalProfileId(uid, orgId);
  return {customToken: await getAuth().createCustomToken(uid, {
    portalOrgId: orgId,
    portalProfileId: profileId,
    portalCredentialAuthTime: credentialTimeForPortalSession(request.auth!.token),
  })};
}

export const openPortalSession = onCall(runtime, async (request) => {
  const identity = await currentIdentity(request);
  const orgId = inputId(request.data?.orgId);
  if (!isPortalOrgId(orgId)) return denyPortal();
  const [org, member, operation] = await db.getAll(
    db.collection("organizations").doc(orgId),
    db.collection("users").doc(portalProfileId(identity.uid, orgId)),
    portalAccountOperation(identity.uid),
  );
  if (operation.get("deleting") === true) return inactiveAccount();
  if (!exactPortalOrganization(orgId, org.data()) ||
      !isBoundPortalProfile(identity.uid, orgId, member.data())) return denyPortal();
  return scopedToken(identity.uid, orgId, request);
});

type InviteAcceptance = {
  uid: string;
  email: string;
  displayName?: string;
  orgId: string;
  invitationId: string;
  token: string;
  now: Date;
};

export async function acceptMembership(input: InviteAcceptance): Promise<void> {
  const {uid, email, displayName, orgId, invitationId, token, now} = input;
  const branded = isPortalOrgId(orgId);
  const primaryRef = db.collection("users").doc(uid);
  const profileRef = db.collection("users").doc(branded ? portalProfileId(uid, orgId) : uid);
  const orgRef = db.collection("organizations").doc(orgId);
  const inviteRef = orgRef.collection("invitations").doc(invitationId);
  const lookupRef = db.collection("invitationLookups").doc(token);

  await db.runTransaction(async (transaction) => {
    const [org, invite, lookup, operation] = await transaction.getAll(
      orgRef, inviteRef, lookupRef, portalAccountOperation(uid),
    );
    const data = invite.data();
    const lookupData = lookup.data();
    if (operation.get("deleting") === true) return inactiveAccount();
    if (!org.exists || org.get("id") !== orgId ||
        (branded && !exactPortalOrganization(orgId, org.data())) ||
        !data || !lookupData || data.orgId !== orgId || data.token !== token ||
        !portalRoles.includes(data.role) || lookupData.token !== token ||
        lookupData.orgId !== orgId || lookupData.invitationId !== invitationId ||
        normalizeInvitationRecipient(data.email) !== email ||
        normalizeInvitationRecipient(lookupData.email) !== email) {
      return denyInvitation();
    }

    const existing = (await transaction.get(profileRef)).data();
    const sameActiveProfile = branded ? isBoundPortalProfile(uid, orgId, existing) :
      existing?.id === uid && existing.orgId === orgId && existing.isActive === true;
    if (data.status === "accepted" && lookupData.status === "accepted" &&
        data.acceptedByUid === uid && data.acceptedProfileId === profileRef.id &&
        sameActiveProfile) return;
    if (data.status !== "pending" || lookupData.status !== "pending" ||
        dateMs(data.expiresAt) <= now.getTime() || dateMs(lookupData.expiresAt) <= now.getTime()) {
      return denyInvitation();
    }
    if (existing && !sameActiveProfile) return denyInvitation();

    const inviterId = inputId(data.invitedBy);
    const inviter = await transaction.get(db.collection("users").doc(inviterId));
    if (!inviteRoleAllowed(inviter.data(), orgId, data)) return denyInvitation();

    if (!sameActiveProfile) {
      const primary = branded ? (await transaction.get(primaryRef)).data() : existing;
      // If a user previously joined a branded league as their primary profile,
      // keep their existing role and references until an explicit migration.
      if (branded && primary?.orgId === orgId) {
        throw new HttpsError("failed-precondition", "This league already uses your original profile.");
      }
      const name = [primary?.displayName, displayName, data.displayName]
        .find((value) => typeof value === "string" && value.trim().length > 0);
      if (typeof name !== "string" || name.trim().length > 120) {
        throw new HttpsError("invalid-argument", "Enter a name with at most 120 characters.");
      }
      transaction.create(profileRef, {
        id: profileRef.id,
        ...(branded ? {portalIdentityUid: uid} : {}),
        email,
        displayName: name.trim(),
        title: normalizeInvitationProfileTitle(data.title),
        role: data.role,
        orgId,
        isActive: true,
        leagueIds: inviteScopes(data.leagueIds),
        hubIds: inviteScopes(data.hubIds),
        teamIds: inviteScopes(data.teamIds),
        createdAt: now.toISOString(),
        acceptedInvitationId: invitationId,
      });
    }

    transaction.update(inviteRef, {
      status: "accepted",
      acceptedAt: FieldValue.serverTimestamp(),
      acceptedByUid: uid,
      acceptedProfileId: profileRef.id,
    });
    transaction.update(lookupRef, {status: "accepted"});
  });
}

export const acceptPortalMembership = onCall(runtime, async (request) => {
  const identity = await currentIdentity(request);
  const token = normalizeInvitationToken(request.data?.token);
  if (!token) return denyInvitation();
  const orgId = inputId(request.data?.orgId);
  const invitationId = inputId(request.data?.invitationId);
  const displayName = typeof request.data?.displayName === "string" ?
    request.data.displayName : identity.displayName;
  await acceptMembership({
    uid: identity.uid,
    email: normalizeInvitationRecipient(identity.email)!,
    displayName,
    orgId,
    invitationId,
    token,
    now: new Date(),
  });
  return isPortalOrgId(orgId) ? scopedToken(identity.uid, orgId, request) : {};
});
