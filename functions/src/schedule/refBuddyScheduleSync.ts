import {getApp} from "firebase-admin/app";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {logger} from "firebase-functions";
import {defineBoolean, defineSecret} from "firebase-functions/params";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {db} from "../helpers";
import {
  PortalBrand,
  ScheduleHold,
  ScheduleIntegration,
  prepareScheduleSnapshot,
  planRefBuddyPublication,
  readScheduleIntegration,
  refBuddyScheduleGameLimit,
  refBuddyScheduleSchema,
  signedScheduleHeaders,
  verifyScheduleWindowEvent,
} from "./refBuddyScheduleContract";
import {refBuddyPortalOrganizations} from "./refBuddyPortalScope";

const enabled = defineBoolean("REF_BUDDY_PORTAL_SCHEDULE_ENABLED", {default: false});
const secret = defineSecret("REF_BUDDY_PORTAL_SCHEDULE_SECRET");
const exportUrl = "https://api.refbuddy.ca/internal/league-hub/schedule/v1";
const requestTimeoutMs = 30_000;
const responseMaxBytes = 8_000_000;

async function fetchSnapshot(config: ScheduleIntegration): Promise<unknown> {
  const body = JSON.stringify({schemaVersion: refBuddyScheduleSchema, scope: config.scope});
  const response = await fetch(exportUrl, {
    method: "POST",
    headers: signedScheduleHeaders(secret.value(), body, new Date()),
    redirect: "error",
    signal: AbortSignal.timeout(requestTimeoutMs),
    body,
  });
  if (!response.ok || !response.body) {
    throw new ScheduleHold("Ref Buddy schedule is temporarily unavailable.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > responseMaxBytes) {
        await reader.cancel();
        throw new ScheduleHold("Ref Buddy schedule exceeds the supported response size.");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function millis(value: unknown): number {
  return value instanceof Timestamp ? value.toMillis() : 0;
}

function configStillCurrent(
  data: FirebaseFirestore.DocumentData,
  brand: PortalBrand,
  config: ScheduleIntegration,
): boolean {
  return JSON.stringify(readScheduleIntegration(data, brand)) === JSON.stringify(config);
}

async function syncPortalSchedule(orgId: string, brand: PortalBrand): Promise<void> {
  const organization = db.collection("organizations").doc(orgId);
  const profile = await organization.get();
  if (!profile.exists) return;

  const health = organization.collection("scheduleSync").doc("state");
  const control = organization.collection("_scheduleSyncRuns").doc("refBuddy");
  const startedAt = Date.now();
  try {
    const config = readScheduleIntegration(profile.data() ?? {}, brand);
    if (!config) return;
    const snapshot = prepareScheduleSnapshot(await fetchSnapshot(config), config, new Date());
    const mappedTeamRefs = config.mappings.map((mapping) => organization
      .collection("leagues").doc(mapping.leagueId)
      .collection("hubs").doc(mapping.hubId)
      .collection("teams").doc(mapping.teamId));
    const eventCollection = organization.collection("scheduleEvents");
    const windowQuery = eventCollection.orderBy("startsAt").startAt(new Date(config.scope.from))
      .endBefore(new Date(config.scope.to)).limit(refBuddyScheduleGameLimit + 1);
    const incomingIds = new Set(snapshot.events.map((event) => event.id));

    // One transaction publishes the entire qualified window, its monotonic
    // watermark and success health. Never split a published snapshot into batches.
    await db.runTransaction(async (transaction) => {
      const [currentOrg, fence, ...mappedTeams] = await transaction.getAll(organization, control, ...mappedTeamRefs);
      const existing = await transaction.get(windowQuery);
      if (snapshot.expiresAt.getTime() <= Date.now() || !configStillCurrent(currentOrg.data() ?? {}, brand, config) ||
          millis(fence.get("lastGeneratedAt")) >= snapshot.generatedAt.getTime() ||
          millis(fence.get("lastSourceAsOf")) > snapshot.sourceAsOf.getTime()) {
        throw new ScheduleHold("Schedule integration changed or returned an older snapshot.");
      }
      if (mappedTeams.some((team) => !team.exists)) {
        throw new ScheduleHold("Schedule mappings refer to teams that are unavailable in this organization.");
      }
      if (existing.size > refBuddyScheduleGameLimit) {
        throw new ScheduleHold("The approved schedule window exceeds the atomic publication limit.");
      }
      for (const current of existing.docs) {
        verifyScheduleWindowEvent({
          source: current.get("source"),
          sourceSeasonId: current.get("sourceSeasonId"),
          isActive: current.get("isActive"),
        }, config.scope.seasonId, incomingIds.has(current.id));
      }
      const currentById = new Map(existing.docs.map((current) => [current.id, current.data()] as const));
      // A canonical game may have moved across the previous query bounds.
      // Read incoming document IDs not returned by the window before any writes.
      const missingRefs = snapshot.events
        .filter(({id}) => !currentById.has(id))
        .map(({id}) => eventCollection.doc(id));
      if (missingRefs.length > 0) {
        for (const current of await transaction.getAll(...missingRefs)) {
          const data = current.data();
          if (data) currentById.set(current.id, data);
        }
      }
      const {publish, heldFinalIds} = planRefBuddyPublication(
        snapshot.events, currentById, fence.get("lastHeldFinalIds"),
      );
      const partial = heldFinalIds.length > 0;
      if (snapshot.expiresAt.getTime() <= Date.now()) {
        throw new ScheduleHold("Ref Buddy schedule readiness expired before publication.");
      }
      for (const {id: eventId, ...event} of publish) {
        transaction.set(eventCollection.doc(eventId), {
          ...event,
          orgId,
          sourceAsOf: snapshot.sourceAsOf,
          updatedAt: FieldValue.serverTimestamp(),
        }, {merge: true});
      }
      transaction.set(control, {
        lastGeneratedAt: snapshot.generatedAt,
        lastSourceAsOf: snapshot.sourceAsOf,
        lastReadinessReceiptSHA256: snapshot.receiptSHA256,
        lastReadinessProjectionSHA256: snapshot.projectionSHA256,
        lastHeldFinalIds: heldFinalIds,
      }, {merge: true});
      transaction.set(health, {
        provider: "ref_buddy",
        status: partial ? "warning" : "ok",
        message: partial ? "One or more published finals need separate score evidence." :
          "Ref Buddy schedule is up to date.",
        lastAttemptAt: FieldValue.serverTimestamp(),
        ...(partial ? {} : {lastSuccessAt: FieldValue.serverTimestamp()}),
        sourceAsOf: snapshot.sourceAsOf,
        sourceSeasonId: config.scope.seasonId,
        eventCount: snapshot.events.length,
        heldFinalCount: heldFinalIds.length,
      }, {merge: true});
    });
  } catch (error: unknown) {
    // Avoid exposing upstream request details or credentials in Firestore or logs.
    const status = error instanceof ScheduleHold ? "warning" : "error";
    const message = error instanceof ScheduleHold ? error.message : "Ref Buddy schedule could not be refreshed.";
    await db.runTransaction(async (transaction) => {
      const [currentOrg, currentHealth] = await transaction.getAll(organization, health);
      const data = currentOrg.data();
      if (data?.portalBrand !== brand || data.refBuddyScheduleIntegration?.brand !== brand ||
          data.refBuddyScheduleIntegration?.enabled !== true ||
          millis(currentHealth.get("lastAttemptAt")) > startedAt) return;
      transaction.set(health, {
        provider: "ref_buddy",
        status,
        message,
        lastAttemptAt: FieldValue.serverTimestamp(),
      }, {merge: true});
    });
    logger.warn("Ref Buddy schedule refresh held.", {orgId, status});
  }
}

export const syncRefBuddyPortalSchedules = onSchedule({
  schedule: "every 15 minutes",
  timeoutSeconds: 300,
  secrets: [secret],
}, async () => {
  if (!enabled.value()) return;
  const projectId = getApp().options.projectId ?? process.env.GCLOUD_PROJECT;
  if (projectId !== "jdb-league-hub" || process.env.FIRESTORE_EMULATOR_HOST) return;
  for (const [orgId, brand] of Object.entries(refBuddyPortalOrganizations)) {
    try {
      await syncPortalSchedule(orgId, brand);
    } catch {
      logger.error("Ref Buddy schedule refresh could not be checked.", {orgId});
    }
  }
});
