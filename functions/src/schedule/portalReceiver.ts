import { getApp } from "firebase-admin/app";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { onRequest } from "firebase-functions/v2/https";
import { db } from "../helpers";
import {
  authenticate,
  checksum,
  expired,
  groups,
  project,
  reconcile,
  requireCalendar,
  Team,
} from "./portalCalendar";

const now = () => Math.floor(Date.now() / 1000);

// Only authenticated snapshots reach Firestore. The deployment starts disabled.
// Private control and replay state are outside the client-readable collections.
export const receiveRefBuddyCalendar = onRequest(
  {
    region: "us-central1",
    timeoutSeconds: 180,
    memory: "512MiB",
    maxInstances: 2,
    concurrency: 1,
  },
  async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (
      req.method !== "POST" ||
      !req.is("application/json") ||
      (getApp().options.projectId ?? process.env.GCLOUD_PROJECT) !== "jdb-league-hub" ||
      process.env.FIRESTORE_EMULATOR_HOST
    ) {
      res.sendStatus(403);
      return;
    }
    let packet;
    try {
      packet = authenticate(req.rawBody, req.get("X-Calendar-Signature") ?? "", now());
    } catch {
      res.sendStatus(403);
      return;
    }
    const s = packet;
    const org = db.doc("organizations/silent-ice-" + s.brand);
    const control = org.collection("_scheduleSyncRuns").doc("calendar-v1");
    const health = org.collection("scheduleSync").doc("state");
    const events = org.collection("scheduleEvents");
    const roster: Record<string, string> = groups[s.brand];
    try {
      const result = await db.runTransaction(
        async (tx) => {
          const [profile, config] = await tx.getAll(org, control);
          requireCalendar(
            profile.get("portalBrand") === s.brand &&
              profile.get("scheduleIntegration.enabled") !== true &&
              profile.get("refBuddyScheduleIntegration.enabled") !== true &&
              config.exists &&
              config.get("season") === s.season &&
              config.get("brand") === s.brand &&
              (s.preview ||
                (config.get("enabled") === true && s.captured > (config.get("lastCapture") ?? 0))),
          );
          const teams: Team[] = [];
          const hubs = org.collection("leagues").doc(s.brand).collection("hubs");
          const hubDocs = await tx.getAll(
            ...Object.keys(roster).map((d) => hubs.doc(s.brand + "-division-" + d)),
          );
          for (const hub of hubDocs) {
            const division = hub.id.split("-").pop()!;
            requireCalendar(
              hub.exists &&
                hub.get("name") === roster[division] &&
                hub.get("leagueId") === s.brand &&
                hub.get("orgId") === org.id,
            );
            const list = await tx.get(
              hub.ref.collection("teams").select("name", "leagueId", "hubId", "orgId").limit(64),
            );
            requireCalendar(list.size > 0 && list.size < 64);
            for (const team of list.docs) {
              requireCalendar(
                team.get("leagueId") === s.brand &&
                  team.get("hubId") === hub.id &&
                  team.get("orgId") === org.id,
              );
              teams.push({
                league: s.brand,
                hub: hub.id,
                hubName: roster[division],
                id: team.id,
                name: team.get("name"),
              });
            }
          }
          teams.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          requireCalendar(
            new Set(teams.map((t) => t.id)).size === teams.length &&
              checksum(teams) === config.get("rosterHash"),
          );
          const incoming = s.games.map((g) => project(s.brand, s.season, g, teams, s.captured));
          const census = await tx.get(
            events
              .select(
                "source",
                "sourceSeasonId",
                "sourceUid",
                "orgId",
                "status",
                "firstTeamName",
                "secondTeamName",
                "portalHash",
              )
              .limit(3001),
          );
          requireCalendar(
            census.size <= 3000 &&
              census.docs.every(
                (d) =>
                  d.get("source") === "ref_buddy" &&
                  d.get("orgId") === org.id &&
                  d.get("sourceSeasonId") === s.season &&
                  d.id === "rb-" + d.get("sourceUid"),
              ),
          );
          const existing = new Map(census.docs.map((d) => [d.id, d.data()]));
          const { changed, protectedFinals, missing } = reconcile(incoming, existing);
          const stats = {
            capture: s.captured,
            events: incoming.length,
            finals: s.games.filter((g) => g.scores !== null).length,
            held: s.held.length,
            changed: changed.length,
            protectedFinals,
            missing,
            projection: checksum(incoming.map((i) => i.hash)),
          };
          requireCalendar(!expired(s, now()));
          if (s.preview) return stats;
          if (!config.get("lastCapture")) {
            requireCalendar(census.empty && config.get("initialProjection") === stats.projection);
          }
          requireCalendar(missing <= Math.max(3, Math.floor(census.size * 0.02)));
          for (const { id, event, hash } of changed) {
            tx.set(events.doc(id), {
              ...event,
              portalHash: hash,
              updatedAt: FieldValue.serverTimestamp(),
              sourceAsOf: Timestamp.fromMillis(s.captured * 1000),
            });
          }
          const warning = missing > 0 || protectedFinals > 0;
          tx.update(control, { lastCapture: s.captured, stats });
          tx.set(health, {
            provider: "ref_buddy",
            status: warning ? "warning" : "ok",
            eventCount: census.size + incoming.filter((i) => !existing.has(i.id)).length,
            sourceSeasonId: s.season,
            sourceAsOf: Timestamp.fromMillis(s.captured * 1000),
            lastAttemptAt: FieldValue.serverTimestamp(),
            lastSuccessAt: FieldValue.serverTimestamp(),
            message: warning
              ? "Some prior games or results were preserved for review."
              : "Verified Ref Buddy calendar.",
            heldCount: s.held.length,
            protectedFinals,
            missing,
          });
          return stats;
        },
        { maxAttempts: 2 },
      );
      res.json({ brand: s.brand, preview: s.preview, ...result });
    } catch {
      res.sendStatus(409);
    }
  },
);
