const assert = require("node:assert/strict");
const {test} = require("node:test");
const {Timestamp} = require("firebase-admin/firestore");
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("The Firestore emulator is required.");
process.env.GCLOUD_PROJECT = "demo-league-hub-membership-rules";
process.env.FIREBASE_CONFIG = JSON.stringify({projectId: process.env.GCLOUD_PROJECT});
const {db} = require("../lib/helpers");
const {accountDeletionPending, acceptMembership, ensurePortalAccountSignup, openPortalSession, portalAccountOperation} = require("../lib/portalMembership");
const {completeAccountCredentialDeletion, recordAccountCredentialDeletion} = require("../lib/accountDeletion");
const {portalProfileId} = require("../lib/portalActor");

const canonicalUid = "shared-league-staff";
const email = "test-user@example.com";
const jphl = "legacy-invite-org";
const hsl = "silent-ice-hsl";
const fsl = "silent-ice-fsl";
const now = new Date("2026-11-28T20:00:00Z");
const future = Timestamp.fromMillis(now.getTime() + 60000);

async function createInvitation(orgId, invitationId, token, role, overrides = {}) {
  const data = {
    orgId,
    token,
    role,
    hubIds: [],
    leagueIds: [],
    teamIds: [],
    email,
    invitedBy: "invitations-platform-owner",
    status: "pending",
    expiresAt: future,
    ...overrides,
  };
  await db.batch()
    .set(db.doc(`organizations/${orgId}/invitations/${invitationId}`), data)
    .set(db.doc(`invitationLookups/${token}`), {...data, invitationId})
    .commit();
  return {uid: canonicalUid, email: data.email, displayName: "Shared staff", orgId, invitationId, token, now};
}

test("one authenticated identity accepts league-specific roles and keeps the JPHL profile", async () => {
  const owner = "invitations-platform-owner";
  const primary = {id: canonicalUid, orgId: jphl, role: "managerAdmin", isActive: true, email};
  await db.batch()
    .set(db.doc(`users/${owner}`), {id: owner, orgId: jphl, role: "platformOwner", isActive: true})
    .set(db.doc(`users/${canonicalUid}`), primary)
    .set(db.doc(`organizations/${jphl}`), {id: jphl})
    .set(db.doc(`organizations/${hsl}`), {id: hsl, portalBrand: "hsl"})
    .set(db.doc(`organizations/${fsl}`), {id: fsl, portalBrand: "fsl"})
    .commit();

  const hockey = await createInvitation(hsl, "staff-invite", "a".repeat(32), "staff");
  const female = await createInvitation(fsl, "admin-invite", "b".repeat(32), "superAdmin");
  await Promise.all([acceptMembership(hockey), acceptMembership(hockey), acceptMembership(female)]);
  const hockeyProfile = db.doc(`users/${portalProfileId(canonicalUid, hsl)}`);
  const femaleProfile = db.doc(`users/${portalProfileId(canonicalUid, fsl)}`);
  assert.deepEqual((await db.doc(`users/${canonicalUid}`).get()).data(), primary);
  assert.equal((await hockeyProfile.get()).get("role"), "staff");
  assert.equal((await femaleProfile.get()).get("role"), "superAdmin");
  assert.equal((await hockeyProfile.get()).get("portalIdentityUid"), canonicalUid);
  assert.equal((await femaleProfile.get()).get("portalIdentityUid"), canonicalUid);
  assert.equal((await db.doc(`invitationLookups/${hockey.token}`).get()).get("status"), "accepted");
  await assert.rejects(acceptMembership({...hockey, uid: "wrong-identity"}), {code: "permission-denied"});
  await assert.rejects(acceptMembership({...hockey, orgId: fsl}), {code: "permission-denied"});
  await hockeyProfile.update({isActive: false});
  await assert.rejects(acceptMembership(hockey), {code: "permission-denied"});
  assert.equal((await femaleProfile.get()).get("isActive"), true);

  const invitedUid = "joined-portal-before-jphl";
  const secondEmail = {email: "portal-first@example.com"};
  const portalFirst = await createInvitation(hsl, "portal-first-invite", "1".repeat(32), "staff", secondEmail);
  await acceptMembership({...portalFirst, uid: invitedUid});
  assert.equal((await db.doc(`users/${invitedUid}`).get()).exists, false);
  const nextPortal = await createInvitation(fsl, "second-portal-invite", "2".repeat(32), "staff", secondEmail);
  await acceptMembership({...nextPortal, uid: invitedUid, displayName: undefined});
  assert.equal((await db.doc(`users/${portalProfileId(invitedUid, fsl)}`).get()).get("displayName"), "Shared staff");
  const existing = await createInvitation(jphl, "original-league-invite", "c".repeat(32), "staff", secondEmail);
  await acceptMembership({...existing, uid: invitedUid, displayName: undefined});
  const newlyJoinedLegacy = await db.doc(`users/${invitedUid}`).get();
  assert.equal(newlyJoinedLegacy.get("orgId"), jphl);
  assert.equal(newlyJoinedLegacy.get("displayName"), "Shared staff");

  const expired = await createInvitation(hsl, "expired-invite", "d".repeat(32), "staff", {
    expiresAt: Timestamp.fromMillis(now.getTime() - 1),
  });
  await assert.rejects(acceptMembership(expired), {code: "permission-denied"});
  const wrongEmail = await createInvitation(fsl, "other-email-invite", "e".repeat(32), "staff");
  await assert.rejects(acceptMembership({...wrongEmail, email: "other@example.com"}), {code: "permission-denied"});
  const elevation = await createInvitation(fsl, "forged-platform-role", "f".repeat(32), "platformOwner");
  await assert.rejects(acceptMembership(elevation), {code: "permission-denied"});
  await portalAccountOperation(canonicalUid).set({lockUntil: future});
  await assert.rejects(acceptMembership(female), {code: "failed-precondition"});
  await portalAccountOperation(canonicalUid).set({credentialDeletionPending: future});
  await assert.rejects(acceptMembership(female), {code: "failed-precondition"});
  await portalAccountOperation(canonicalUid).set({lockUntil: Timestamp.fromMillis(now.getTime() - 1)});
  await acceptMembership(female);
});

test("portal signup and session callables are disabled unless explicitly enabled", async () => {
  await assert.rejects(ensurePortalAccountSignup.run({data: {orgId: hsl}}), {code: "failed-precondition"});
  await assert.rejects(openPortalSession.run({data: {orgId: hsl}}), {code: "failed-precondition"});
});


test("credential deletion recovers after an interrupted Auth request and ignores duplicate deliveries", async () => {
  const uid = "pending-credential-deletion";
  const operation = portalAccountOperation(uid);
  const primary = db.doc(`users/${uid}`);
  const secondary = db.doc(`users/${portalProfileId(uid, hsl)}`);
  const unrelated = db.doc("users/unrelated-credential");
  const lease = Timestamp.fromMillis(Date.now() + 60_000);
  const stale = Timestamp.fromMillis(lease.toMillis() - 1);
  await db.batch()
    .set(operation, {lockUntil: lease})
    .set(primary, {id: uid, orgId: jphl})
    .set(secondary, {id: secondary.id, orgId: hsl, portalIdentityUid: uid})
    .set(unrelated, {id: unrelated.id, orgId: fsl})
    .commit();

  await assert.rejects(recordAccountCredentialDeletion(operation, stale, [primary, secondary]), {code: "deadline-exceeded"});
  assert.equal((await primary.get()).exists, true);
  await recordAccountCredentialDeletion(operation, lease, [primary, secondary]);
  assert.equal((await primary.get()).exists, false);
  assert.equal((await secondary.get()).exists, false);
  assert.equal((await unrelated.get()).exists, true);

  const attempts = [];
  const deleteAuthUser = async (targetUid) => {
    attempts.push(targetUid);
    // A lost response may mean Firebase deleted the credential before this
    // invocation was interrupted. The subsequent retry must still finalize.
    const code = attempts.length === 1 ? "app/network-error" : "auth/user-not-found";
    throw Object.assign(new Error(code), {code});
  };
  await completeAccountCredentialDeletion(operation, stale, deleteAuthUser);
  assert.deepEqual(attempts, []);
  await assert.rejects(completeAccountCredentialDeletion(operation, lease, deleteAuthUser), {code: "app/network-error"});
  const pending = await operation.get();
  assert.deepEqual(pending.data(), {credentialDeletionPending: lease});
  assert.equal(accountDeletionPending(pending, new Date(lease.toMillis() + 60_000)), true);

  await completeAccountCredentialDeletion(operation, lease, deleteAuthUser);
  const final = await operation.get();
  assert.equal(final.get("credentialDeletionPending"), undefined);
  assert.equal(accountDeletionPending(final, new Date(Date.now() + 60 * 60 * 1000)), true);
  assert.equal(accountDeletionPending(final, new Date(Date.now() + 66 * 60 * 1000)), false);
  await completeAccountCredentialDeletion(operation, lease, deleteAuthUser);
  assert.deepEqual(attempts, [uid, uid]);
  assert.deepEqual((await operation.get()).data(), final.data());
});
