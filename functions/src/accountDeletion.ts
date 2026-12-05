import * as admin from "firebase-admin";
import {DocumentReference, FieldValue, Timestamp} from "firebase-admin/firestore";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {CallableOptions, HttpsError, onCall} from "firebase-functions/v2/https";
import {
  accountAvatarPath,
  accountDeletionBlockedByOwnership,
  accountDeletionUserMatches,
  hasRecentAuthentication,
  isMissingAuthUserError,
} from "./accountDeletionLogic";
import {db} from "./helpers";
import {accountDeletionPending, credentialTimeForPortalSession, isCurrentPortalCredential, portalAccountOperation} from "./portalMembership";
import {isPortalOrgId, portalProfileId} from "./portalActor";

const runtime: CallableOptions = {
  region: "us-central1",
  timeoutSeconds: 120,
  memory: "512MiB",
};
// Keep the lease alive beyond the callable's timeout so other sessions cannot
// restore access while cleanup is running. A stopped request can be retried.
const deletionLeaseMs = 5 * 60 * 1000;
const deletedCredentialLockMs = 65 * 60 * 1000;

async function removeOrganizationIdentity(userId: string, orgId: string): Promise<void> {
  const writer = db.bulkWriter();
  const results: Promise<{error: unknown} | null>[] = [];
  const queue = (write: Promise<unknown>) => {
    results.push(write.then(() => null, (error: unknown) => ({error})));
  };
  try {
    const teams = await db.collectionGroup("teams")
      .where("memberIds", "array-contains", userId)
      .get();
    for (const team of teams.docs) {
      if (team.data().orgId === orgId) {
        queue(writer.update(team.ref, {
          memberIds: admin.firestore.FieldValue.arrayRemove(userId),
        }));
      }
    }

    const orgRef = db.collection("organizations").doc(orgId);
    const rooms = await orgRef.collection("chatRooms").get();
    for (const room of rooms.docs) {
      const roomData = room.data();
      const participants = Array.isArray(roomData.participants) ?
        roomData.participants.filter((value) => value !== userId) : [];
      const participantNames = typeof roomData.participantNames === "object" &&
        roomData.participantNames !== null ? {...roomData.participantNames} : {};
      delete participantNames[userId];
      if (participants.length !== (roomData.participants ?? []).length) {
        queue(writer.update(room.ref, {
          participants,
          participantNames,
          ...(roomData.type === "direct" ? {
            name: "Archived direct message",
            isArchived: true,
            roomImageUrl: null,
          } : {}),
        }));
      }
      if (roomData.lastMessageSenderId === userId) {
        queue(writer.update(room.ref, {
          lastMessageSenderId: "deleted-account",
          lastMessageBy: "Deleted Account",
        }));
      }

      const authored = await room.ref.collection("messages")
        .where("senderId", "==", userId)
        .get();
      for (const message of authored.docs) {
        queue(writer.update(message.ref, {
          senderId: "deleted-account",
          senderName: "Deleted Account",
          mediaUrl: null,
        }));
      }
      const read = await room.ref.collection("messages")
        .where("readBy", "array-contains", userId)
        .get();
      for (const message of read.docs) {
        queue(writer.update(message.ref, {
          readBy: admin.firestore.FieldValue.arrayRemove(userId),
        }));
      }
    }

    const announcements = await orgRef.collection("announcements")
      .where("authorId", "==", userId)
      .get();
    for (const announcement of announcements.docs) {
      queue(writer.update(announcement.ref, {
        authorId: "deleted-account",
        authorName: "Deleted Account",
      }));
    }

    const announcementReads = await db.collectionGroup("announcementReads")
      .where("userId", "==", userId)
      .get();
    for (const read of announcementReads.docs) {
      if (read.data().orgId === orgId) {
        queue(writer.delete(read.ref));
      }
    }

    const policies = await orgRef.collection("policies")
      .where("uploadedBy", "==", userId)
      .get();
    for (const policy of policies.docs) {
      const versions = Array.isArray(policy.data().versions) ?
        policy.data().versions.map((version: Record<string, unknown>) => ({
          ...version,
          ...(version.uploadedBy === userId ? {
            uploadedBy: "deleted-account",
            uploadedByName: "Deleted Account",
          } : {}),
        })) : [];
      queue(writer.update(policy.ref, {
        uploadedBy: "deleted-account",
        uploadedByName: "Deleted Account",
        versions,
      }));
    }

    const submittedReports = await orgRef.collection("messageReports")
      .where("reporterId", "==", userId)
      .get();
    for (const report of submittedReports.docs) {
      queue(writer.update(report.ref, {reporterId: "deleted-account"}));
    }
    const receivedReports = await orgRef.collection("messageReports")
      .where("reportedUserId", "==", userId)
      .get();
    for (const report of receivedReports.docs) {
      queue(writer.update(report.ref, {reportedUserId: "deleted-account"}));
    }

    const blockers = await db.collection("users")
      .where("orgId", "==", orgId)
      .where("blockedUserIds", "array-contains", userId)
      .get();
    for (const blocker of blockers.docs) {
      queue(writer.update(blocker.ref, {
        blockedUserIds: admin.firestore.FieldValue.arrayRemove(userId),
      }));
    }
  } finally {
    await writer.close();
  }
  const failure = (await Promise.all(results)).find((result) => result !== null);
  if (failure) throw failure.error;
}

export async function recordAccountCredentialDeletion(
  operation: DocumentReference,
  lease: Timestamp,
  memberReferences: readonly DocumentReference[],
): Promise<void> {
  await db.runTransaction(async (transaction) => {
    const current = (await transaction.get(operation)).get("lockUntil");
    if (!(current instanceof Timestamp) || !current.isEqual(lease) || current.toMillis() <= Date.now()) {
      throw new HttpsError("deadline-exceeded", "Account deletion took too long. Please try again.");
    }
    for (const reference of memberReferences) transaction.delete(reference);
    // Pending work has no TTL deadline. A failed or interrupted Auth request must
    // never let a still-valid credential restore any of the deleted profiles.
    transaction.set(operation, {credentialDeletionPending: lease});
  });
}

export async function completeAccountCredentialDeletion(
  operation: DocumentReference,
  marker: Timestamp,
  deleteAuthUser = (uid: string) => admin.auth().deleteUser(uid),
): Promise<void> {
  const pending = (await operation.get()).get("credentialDeletionPending");
  if (!(pending instanceof Timestamp) || !pending.isEqual(marker)) return;

  try {
    await deleteAuthUser(operation.id);
  } catch (error) {
    if (!isMissingAuthUserError(error)) throw error;
  }

  await db.runTransaction(async (transaction) => {
    const current = (await transaction.get(operation)).get("credentialDeletionPending");
    if (!(current instanceof Timestamp) || !current.isEqual(marker)) return;
    // Previously issued ID tokens can remain valid after credential deletion.
    transaction.set(operation, {lockUntil: Timestamp.fromMillis(Date.now() + deletedCredentialLockMs)});
  });
}

export const onAccountCredentialDeletionPending = onDocumentWritten({
  document: "_portalAccountOperations/{userId}",
  region: "us-central1",
  retry: true,
}, async (event) => {
  const operation = event.data?.after;
  const marker = operation?.get("credentialDeletionPending");
  if (operation && marker instanceof Timestamp) {
    await completeAccountCredentialDeletion(operation.ref, marker);
  }
});

export const deleteOwnAccount = onCall(runtime, async (request) => {
  const userId = request.auth?.uid;
  if (!userId) {
    throw new HttpsError("unauthenticated", "Sign in before deleting your account.");
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const token = request.auth!.token;
  const scoped = "portalOrgId" in token || "portalProfileId" in token;
  const credentialTime = scoped ? credentialTimeForPortalSession(token) : token.auth_time;
  if (!hasRecentAuthentication(credentialTime, nowSeconds)) {
    throw new HttpsError(
      "failed-precondition",
      "Sign in again before deleting your account.",
    );
  }
  if (scoped) {
    const identity = await admin.auth().getUser(userId);
    if (identity.disabled || !isCurrentPortalCredential(token, identity.tokensValidAfterTime)) {
      throw new HttpsError("unauthenticated", "Sign in again before deleting your account.");
    }
  }

  const users = db.collection("users");
  const userRef = users.doc(userId);
  const operation = portalAccountOperation(userId);
  const lockUntil = Timestamp.fromMillis(Date.now() + deletionLeaseMs);
  const profiles = await db.runTransaction(async (transaction) => {
    const [primary, linked, lock] = await Promise.all([
      transaction.get(userRef),
      transaction.get(users.where("portalIdentityUid", "==", userId).limit(3)),
      transaction.get(operation),
    ]);
    if (accountDeletionPending(lock, new Date())) {
      throw new HttpsError("failed-precondition", "Your account deletion is already in progress.");
    }
    if (linked.size > 2) {
      throw new HttpsError("failed-precondition", "Your portal memberships could not be verified.");
    }
    const records = primary.exists ? [primary, ...linked.docs] : linked.docs;
    if (records.length === 0) {
      throw new HttpsError("failed-precondition", "Your League Hub profile could not be verified.");
    }

    const profiles = records.map((record) => {
      const profile = record.data()!;
      const orgId = typeof profile.orgId === "string" ? profile.orgId : null;
      const verified = accountDeletionUserMatches(record.id, profile) &&
        (record.id === userId || (orgId !== null && isPortalOrgId(orgId) &&
          profile.portalIdentityUid === userId && portalProfileId(userId, orgId) === record.id));
      if (!verified) {
        throw new HttpsError("failed-precondition", "Your League Hub profile could not be verified.");
      }
      return {id: record.id, ref: record.ref, profile, orgId};
    });
    for (const member of profiles) {
      const org = member.orgId ? await transaction.get(db.collection("organizations").doc(member.orgId)) : null;
      const ownerId = org?.get("ownerId");
      if (accountDeletionBlockedByOwnership(member.id, member.profile, ownerId) || ownerId === userId) {
        throw new HttpsError(
          "failed-precondition",
          "Transfer league ownership before deleting this account.",
        );
      }
    }

    transaction.set(operation, {lockUntil});
    for (const member of profiles) {
      transaction.update(member.ref, {accountDeletionLockedUntil: lockUntil});
    }
    return profiles;
  });

  try {
    for (const member of profiles) {
      const avatarPath = accountAvatarPath(member.id, member.profile);
      if (avatarPath) {
        try {
          await admin.storage().bucket().file(avatarPath).delete({ignoreNotFound: true});
        } catch (error) {
          // A stale profile photo must not block deletion of the account itself.
          console.warn("Unable to remove account avatar", {userId, error});
        }
      }
      if (member.orgId) await removeOrganizationIdentity(member.id, member.orgId);
    }
    await recordAccountCredentialDeletion(operation, lockUntil, profiles.map((member) => member.ref));
  } catch (error) {
    // Cleanup is idempotent. Restore access if the credential has not been
    // removed so the person can retry any unfinished cleanup.
    await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(operation)).get("lockUntil");
      if (!(current instanceof Timestamp) || !current.isEqual(lockUntil)) return;
      for (const member of profiles) {
        transaction.update(member.ref, {accountDeletionLockedUntil: FieldValue.delete()});
      }
      transaction.delete(operation);
    }).catch((releaseError: unknown) => {
      console.error("Unable to release account deletion lock", releaseError);
    });
    throw error;
  }

  // Finish inline for the usual response. The private marker also queues retry
  // through Firestore if this invocation stops after committing profile cleanup.
  await completeAccountCredentialDeletion(operation, lockUntil);
  return {ok: true};
});
