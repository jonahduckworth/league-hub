import {createHash} from "node:crypto";
import {Timestamp} from "firebase-admin/firestore";
import {CallableRequest, HttpsError} from "firebase-functions/v2/https";
import {db} from "./helpers";

export type PortalOrgId = "silent-ice-hsl" | "silent-ice-fsl";
export type PortalActorScope = {
  authUid: string;
  profileId: string;
  portalOrgId: PortalOrgId | null;
};

export function isPortalOrgId(value: unknown): value is PortalOrgId {
  return value === "silent-ice-hsl" || value === "silent-ice-fsl";
}

export function portalProfileId(uid: string, orgId: PortalOrgId): string {
  return "portal-" + createHash("sha256").update(uid).update("\0").update(orgId).digest("hex");
}

export function portalActorScope(auth: CallableRequest["auth"], requestedOrgId: string): PortalActorScope {
  if (!auth?.uid) throw new HttpsError("unauthenticated", "Sign in is required.");
  const token = auth.token;
  const hasOrg = Object.prototype.hasOwnProperty.call(token, "portalOrgId");
  const hasProfile = Object.prototype.hasOwnProperty.call(token, "portalProfileId");
  if (!hasOrg && !hasProfile) {
    return {authUid: auth.uid, profileId: auth.uid, portalOrgId: null};
  }

  const orgId: unknown = token.portalOrgId;
  const profileId: unknown = token.portalProfileId;
  if (!isPortalOrgId(orgId) || orgId !== requestedOrgId || typeof profileId !== "string" ||
      profileId === auth.uid || profileId !== portalProfileId(auth.uid, orgId)) {
    throw new HttpsError("permission-denied", "The portal session is unavailable for this organization.");
  }
  return {authUid: auth.uid, profileId, portalOrgId: orgId};
}

export function accountDeletionLocked(profile: FirebaseFirestore.DocumentData, nowMs = Date.now()): boolean {
  if (!Object.prototype.hasOwnProperty.call(profile, "accountDeletionLockedUntil")) return false;
  const lock = profile.accountDeletionLockedUntil;
  return !(lock instanceof Timestamp) || lock.toMillis() > nowMs;
}

export function portalActorData(
  scope: PortalActorScope,
  snapshot: FirebaseFirestore.DocumentSnapshot,
): FirebaseFirestore.DocumentData {
  const data = snapshot.data();
  const validIdentity = scope.portalOrgId === null
    ? data && !Object.prototype.hasOwnProperty.call(data, "portalIdentityUid")
    : data && data.id === scope.profileId && data.portalIdentityUid === scope.authUid &&
      data.orgId === scope.portalOrgId && ["superAdmin", "managerAdmin", "staff"].includes(data.role);
  if (snapshot.id !== scope.profileId || !validIdentity || data?.isActive !== true || accountDeletionLocked(data)) {
    throw new HttpsError("permission-denied", "Your League Hub profile could not be verified.");
  }
  return {...data, id: snapshot.id};
}

export async function loadPortalActor(
  auth: CallableRequest["auth"],
  orgId: string,
  transaction?: FirebaseFirestore.Transaction,
): Promise<FirebaseFirestore.DocumentData> {
  const scope = portalActorScope(auth, orgId);
  const ref = db.collection("users").doc(scope.profileId);
  const snapshot = await (transaction ? transaction.get(ref) : ref.get());
  return portalActorData(scope, snapshot);
}
