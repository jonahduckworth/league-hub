import type { IdTokenResult, User as FirebaseUser } from "firebase/auth";
import type { AppUser } from "./types";

export type AuthOperationQueue = <T>(work: () => Promise<T>) => Promise<T>;

export function createAuthOperationQueue(): AuthOperationQueue {
  let idle = Promise.resolve();
  return (work) => {
    const operation = idle.then(work);
    idle = operation.then(() => undefined, () => undefined);
    return operation;
  };
}

export function scopedPortalProfileId(claims: IdTokenResult["claims"], orgId: string): string | undefined {
  const profileId = claims.portalProfileId;
  if (claims.portalOrgId !== orgId || typeof profileId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(profileId)) {
    return undefined;
  }
  return profileId;
}

export function matchesScopedPortalProfile(profile: AppUser, identity: FirebaseUser, profileId: string, orgId: string): boolean {
  return profile.id === profileId && profile.portalIdentityUid === identity.uid && profile.orgId === orgId &&
    profile.isActive === true && (profile.role === "superAdmin" || profile.role === "managerAdmin" || profile.role === "staff");
}

export function portalSessionToken(result: { customToken?: unknown }): string {
  if (typeof result?.customToken !== "string" || !result.customToken.trim()) {
    throw new Error("The portal did not return a valid session.");
  }
  return result.customToken;
}
