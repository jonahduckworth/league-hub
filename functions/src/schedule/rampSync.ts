import { HttpsError } from "firebase-functions/v2/https";
import { jphlOrganization, jphlBusy, JphlPace, RampPause } from "./rampPace";
import { missingJphlIdentity, unrelatedJphlCalendar } from "./rampExceptions";
import { guestFallbacks, guestGames, splitGuestMigrations, supplementGuests } from "./rampGuests";
import { isRefBuddyPortalOrganization } from "./refBuddyPortalScope";
import * as admin from "firebase-admin";
import { logger } from "firebase-functions";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { db } from "../helpers";
import {
  ExistingScheduleEvent,
  IncomingScheduleEvent,
  existingSourceSeasonId,
  isSuspiciousScheduleDrop,
  parseRampCalendar,
  reconcileSchedule,
} from "./rampLogic";
import {
  matchRampDirectory,
  parseRampDirectory,
  RampDiscoveryResult,
} from "./rampDiscovery";
import { scheduleTeamMatches, scopeAssociationEvents } from "./rampScope";

type ScheduleIntegration = {
  provider: "ramp";
  enabled: boolean;
  autoDiscoverSeason: boolean;
  baseUrl: string;
  associationId: string;
  seasonId: string;
  legacySourceSeasonId: string;
  timezone: string;
  divisionIds: Record<string, string>;
};

type SourceTeam = {
  id: string;
  hubId: string;
  leagueId: string;
  name: string;
  ageGroup?: string;
  sourceTeamId?: string;
  sourceDivisionId?: string;
};

type RoutableSourceTeam = SourceTeam & {
  sourceTeamId: string;
  sourceDivisionId: string;
};

type FeedResult = {
  team: { id: string; name: string };
  events: IncomingScheduleEvent[];
  error?: string;
};

export type ScheduleSyncResult = {
  status: "ok" | "warning" | "error";
  message: string;
  sourceSeasonId: string;
  seasonDiscoveryStatus: "disabled" | "matched" | "warning";
  seasonDiscoveryMessage: string;
  discoveredSeasonId?: string;
  seasonAutoUpdated: boolean;
  teamFeedsTotal: number;
  teamFeedsSucceeded: number;
  teamFeedsFailed: number;
  eventCount: number;
  added: number;
  updated: number;
  replaced: number;
  removed: number;
  removalsSkipped: boolean;
};

const DEFAULT_BASE_URL = "https://juniorprospectshockeyleague.com";
const syncRuntime = {
  timeoutSeconds: 540,
  memory: "512MiB" as const,
};

type PreparedScheduleSource = {
  integration: ScheduleIntegration;
  teams: RoutableSourceTeam[];
  feedMode: "team" | "association";
  unroutableTeams: SourceTeam[];
  discovery: RampDiscoveryResult | undefined;
  discoveryStatus: ScheduleSyncResult["seasonDiscoveryStatus"];
  discoveryMessage: string;
  changed: boolean;
};

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function integrationFromOrg(data: FirebaseFirestore.DocumentData): ScheduleIntegration | undefined {
  const raw = data.scheduleIntegration;
  if (!raw || typeof raw !== "object" || raw.provider !== "ramp" || raw.enabled !== true) {
    return undefined;
  }
  const associationId = optionalString(raw.associationId);
  const seasonId = optionalString(raw.seasonId);
  if (!associationId || !seasonId) return undefined;
  const divisionIds = raw.divisionIds && typeof raw.divisionIds === "object"
    ? Object.fromEntries(Object.entries(raw.divisionIds)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0)
      .map(([key, value]) => [key.trim(), value.trim()]))
    : {};
  return {
    provider: "ramp",
    enabled: true,
    autoDiscoverSeason: raw.autoDiscoverSeason !== false,
    baseUrl: optionalString(raw.baseUrl)?.replace(/\/$/, "") ?? DEFAULT_BASE_URL,
    associationId,
    seasonId,
    legacySourceSeasonId: optionalString(raw.legacySourceSeasonId) ?? seasonId,
    timezone: optionalString(raw.timezone) ?? "America/Edmonton",
    divisionIds,
  };
}

async function loadSourceTeams(orgId: string, integration: ScheduleIntegration): Promise<SourceTeam[]> {
  const teams: SourceTeam[] = [];
  const leagues = await db.collection("organizations").doc(orgId).collection("leagues").get();
  for (const league of leagues.docs) {
    const hubs = await league.ref.collection("hubs").get();
    for (const hub of hubs.docs) {
      const snapshots = await hub.ref.collection("teams").get();
      for (const team of snapshots.docs) {
        const data = team.data();
        const sourceTeamId = optionalString(data.sourceTeamId);
        const sourceDivisionId = optionalString(data.sourceDivisionId) ??
          integration.divisionIds[optionalString(data.ageGroup) ?? ""];
        teams.push({
          id: team.id,
          hubId: hub.id,
          leagueId: league.id,
          name: optionalString(data.name) ?? team.id,
          ageGroup: optionalString(data.ageGroup),
          sourceTeamId,
          sourceDivisionId,
        });
      }
    }
  }
  return teams;
}

function routableTeams(teams: SourceTeam[]): RoutableSourceTeam[] {
  return teams.filter((team): team is RoutableSourceTeam =>
    Boolean(team.sourceTeamId && team.sourceDivisionId),
  );
}

async function fetchRampDirectory(baseUrl: string, pace?: JphlPace): Promise<string> {
  await pace?.begin();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(new URL("/", baseUrl), {
      signal: controller.signal,
      headers: {
        Accept: "text/html",
        "User-Agent": "LeagueHub-ScheduleDiscovery/1.0",
      },
    });
    pace?.check(response);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    if (!html.toLowerCase().includes("/masterschedule")) {
      throw new Error("The JPHL directory did not contain schedule routes.");
    }
    return html;
  } finally {
    clearTimeout(timeout);
  }
}

async function prepareScheduleSource(
  integration: ScheduleIntegration,
  teams: SourceTeam[],
  pace?: JphlPace,
): Promise<PreparedScheduleSource> {
  const fallback = routableTeams(teams);
  if (!integration.autoDiscoverSeason) {
    return {
      integration,
      teams: fallback,
      feedMode: "association",
      unroutableTeams: [],
      discovery: undefined,
      discoveryStatus: "disabled",
      discoveryMessage: "Automatic season discovery is disabled; using the association archive feed for the configured season.",
      changed: false,
    };
  }

  try {
    const html = await fetchRampDirectory(integration.baseUrl, pace);
    const discovery = matchRampDirectory(parseRampDirectory(html), teams);
    if (discovery.status !== "matched" || !discovery.discoveredSeasonId) {
      return {
        integration,
        teams: fallback,
        feedMode: "team",
        unroutableTeams: teams.filter((team) => !team.sourceTeamId || !team.sourceDivisionId),
        discovery,
        discoveryStatus: "warning",
        discoveryMessage: `${discovery.message} The last known RAMP routes were used.`,
        changed: false,
      };
    }

    const assignments = new Map(discovery.assignments.map((assignment) => [
      assignment.configuredTeamId,
      assignment,
    ]));
    const discoveredTeams = teams.map((team): RoutableSourceTeam => {
      const assignment = assignments.get(team.id);
      if (!assignment) throw new Error(`Discovery did not assign ${team.name}.`);
      return {
        ...team,
        sourceTeamId: assignment.sourceTeamId,
        sourceDivisionId: assignment.sourceDivisionId,
      };
    });
    const changed = discovery.discoveredSeasonId !== integration.seasonId ||
      discoveredTeams.some((team, index) =>
        team.sourceTeamId !== teams[index].sourceTeamId ||
        team.sourceDivisionId !== teams[index].sourceDivisionId,
      );
    return {
      integration: {
        ...integration,
        seasonId: discovery.discoveredSeasonId,
        divisionIds: discovery.divisionIds,
      },
      teams: discoveredTeams,
      feedMode: "team",
      unroutableTeams: [],
      discovery,
      discoveryStatus: "matched",
      discoveryMessage: discovery.message,
      changed,
    };
  } catch (error) {
    if (error instanceof RampPause) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return {
      integration,
      teams: fallback,
      feedMode: "team",
      unroutableTeams: teams.filter((team) => !team.sourceTeamId || !team.sourceDivisionId),
      discovery: undefined,
      discoveryStatus: "warning",
      discoveryMessage: `Automatic season discovery failed (${message}); the last known RAMP routes were used.`,
      changed: false,
    };
  }
}

function calendarUrl(integration: ScheduleIntegration, team: RoutableSourceTeam): string {
  const url = new URL(`/calendar/master-schedule/${integration.associationId}.ics`, integration.baseUrl);
  url.searchParams.set("SID", integration.seasonId);
  url.searchParams.set("CATID", "0");
  url.searchParams.set("DID", team.sourceDivisionId);
  url.searchParams.set("TID", team.sourceTeamId);
  url.searchParams.set("TZ", integration.timezone);
  return url.toString();
}

function associationCalendarUrl(integration: ScheduleIntegration): string {
  const url = new URL(`/calendar/master-schedule/${integration.associationId}.ics`, integration.baseUrl);
  url.searchParams.set("SID", integration.seasonId);
  url.searchParams.set("CATID", "0");
  url.searchParams.set("TZ", integration.timezone);
  return url.toString();
}

async function fetchTeamFeed(
  integration: ScheduleIntegration,
  team: RoutableSourceTeam,
  pace?: JphlPace,
): Promise<FeedResult> {
  await pace?.begin();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(calendarUrl(integration, team), {
      signal: controller.signal,
      headers: {
        Accept: "text/calendar, text/plain;q=0.9",
        "User-Agent": "LeagueHub-ScheduleSync/1.0",
      },
    });
    pace?.check(response);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const calendar = await response.text();
    const events = parseRampCalendar(calendar, integration.timezone).map((event) => ({
      ...event,
      sourceSeasonId: integration.seasonId,
      firstTeamId: scheduleTeamMatches(team, event.firstTeamName, event.division)
        ? team.id
        : undefined,
      secondTeamId: scheduleTeamMatches(team, event.secondTeamName, event.division)
        ? team.id
        : undefined,
      teamIds: [team.id],
      hubIds: [team.hubId],
      leagueIds: [team.leagueId],
    }));
    return { team, events };
  } catch (error) {
    if (error instanceof RampPause) throw error;
    return {
      team,
      events: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchFeeds(
  integration: ScheduleIntegration,
  teams: RoutableSourceTeam[],
  pace?: JphlPace,
): Promise<FeedResult[]> {
  const results: FeedResult[] = new Array(teams.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(pace ? 1 : 8, teams.length) }, async () => {
    while (nextIndex < teams.length) {
      const index = nextIndex++;
      results[index] = await fetchTeamFeed(integration, teams[index], pace);
    }
  });
  await Promise.all(workers);
  return results;
}

async function fetchAssociationFeed(
  integration: ScheduleIntegration,
  teams: SourceTeam[],
  pace?: JphlPace,
): Promise<FeedResult> {
  const source = { id: "association", name: "JPHL association archive" };
  await pace?.begin();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(associationCalendarUrl(integration), {
      signal: controller.signal,
      headers: {
        Accept: "text/calendar, text/plain;q=0.9",
        "User-Agent": "LeagueHub-ScheduleSync/1.0",
      },
    });
    pace?.check(response);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const calendar = await response.text();
    const parsed = parseRampCalendar(calendar, integration.timezone);
    if (parsed.length === 0) {
      throw new Error(`RAMP returned no games for season ${integration.seasonId}; verify the historical season ID.`);
    }
    return {
      team: source,
      events: scopeAssociationEvents(parsed, integration.seasonId, teams),
    };
  } catch (error) {
    if (error instanceof RampPause) throw error;
    return {
      team: source,
      events: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function aggregateEvents(results: FeedResult[]): IncomingScheduleEvent[] {
  const events = new Map<string, IncomingScheduleEvent>();
  for (const result of results) {
    if (result.error) continue;
    for (const event of result.events) {
      const existing = events.get(event.sourceUid);
      if (!existing) {
        events.set(event.sourceUid, event);
        continue;
      }
      existing.firstTeamId ??= event.firstTeamId;
      existing.secondTeamId ??= event.secondTeamId;
      existing.teamIds = [...new Set([...existing.teamIds, ...event.teamIds])];
      existing.hubIds = [...new Set([...existing.hubIds, ...event.hubIds])];
      existing.leagueIds = [...new Set([...existing.leagueIds, ...event.leagueIds])];
    }
  }
  return [...events.values()].sort((first, second) => first.startsAt.getTime() - second.startsAt.getTime());
}

function toDate(value: unknown): Date {
  if (value instanceof admin.firestore.Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string") return new Date(value);
  return new Date(0);
}

function localScheduleFields(event: IncomingScheduleEvent): {
  localDate: string;
  localStartTime: string;
  localEndTime: string;
} {
  const parts = (date: Date) => Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: event.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const start = parts(event.startsAt);
  const end = parts(event.endsAt);
  return {
    localDate: `${start.year}-${start.month}-${start.day}`,
    localStartTime: `${start.hour}:${start.minute}`,
    localEndTime: `${end.hour}:${end.minute}`,
  };
}

async function loadExistingEvents(
  orgId: string,
  currentSourceSeasonId: string,
): Promise<ExistingScheduleEvent[]> {
  const snapshot = await db.collection("organizations").doc(orgId)
    .collection("scheduleEvents").where("source", "==", "ramp").get();
  return snapshot.docs.map((document) => {
    const data = document.data();
    return {
      id: document.id,
      // Before season-aware syncing, all RAMP records belonged to the one
      // configured season. Adopt those legacy records into that current season
      // on their next successful upsert instead of duplicating them.
      sourceSeasonId: existingSourceSeasonId(data.sourceSeasonId, currentSourceSeasonId),
      sourceUid: optionalString(data.sourceUid) ?? document.id,
      previousSourceUids: Array.isArray(data.previousSourceUids)
        ? data.previousSourceUids.filter((value): value is string => typeof value === "string")
        : [],
      startsAt: toDate(data.startsAt),
      firstTeamName: optionalString(data.firstTeamName) ?? "",
      secondTeamName: optionalString(data.secondTeamName) ?? "",
      title: optionalString(data.title) ?? "",
      location: optionalString(data.location),
      firstTeamId: optionalString(data.firstTeamId),
      secondTeamId: optionalString(data.secondTeamId),
      teamIds: Array.isArray(data.teamIds)
        ? data.teamIds.filter((value): value is string => typeof value === "string")
        : [],
      hubIds: Array.isArray(data.hubIds)
        ? data.hubIds.filter((value): value is string => typeof value === "string")
        : [],
      leagueIds: Array.isArray(data.leagueIds)
        ? data.leagueIds.filter((value): value is string => typeof value === "string")
        : [],
      isActive: data.isActive !== false,
      guestOnly: data.guestOnly === true,
      status: optionalString(data.status),
      firstScore: typeof data.firstScore === "number" ? data.firstScore : undefined,
      secondScore: typeof data.secondScore === "number" ? data.secondScore : undefined,
      sourceMissingSince: data.sourceMissingSince ? toDate(data.sourceMissingSince) : undefined,
    };
  });
}

async function writeReconciliation(
  orgId: string,
  reconciliation: ReturnType<typeof reconcileSchedule>,
): Promise<void> {
  const events = db.collection("organizations").doc(orgId).collection("scheduleEvents");
  let batch = db.batch();
  let pending = 0;
  const commit = async () => {
    if (pending === 0) return;
    await batch.commit();
    batch = db.batch();
    pending = 0;
  };
  const addWrite = async (reference: FirebaseFirestore.DocumentReference, data: FirebaseFirestore.DocumentData) => {
    batch.set(reference, data, { merge: true });
    pending++;
    if (pending >= 450) await commit();
  };

  for (const upsert of reconciliation.upserts) {
    const event = upsert.event;
    const localFields = localScheduleFields(event);
    await addWrite(events.doc(upsert.id), {
      source: "ramp",
      ...(upsert.guestOnly ? { guestOnly: true } : {}),
      sourceSeasonId: event.sourceSeasonId,
      sourceUid: event.sourceUid,
      previousSourceUids: upsert.previousSourceUids,
      sourceGameId: event.sourceGameId ?? null,
      firstTeamId: event.firstTeamId ?? null,
      secondTeamId: event.secondTeamId ?? null,
      teamIds: event.teamIds,
      hubIds: event.hubIds,
      leagueIds: event.leagueIds,
      division: event.division ?? null,
      title: event.title,
      firstTeamName: event.firstTeamName,
      secondTeamName: event.secondTeamName,
      startsAt: admin.firestore.Timestamp.fromDate(event.startsAt),
      endsAt: admin.firestore.Timestamp.fromDate(event.endsAt),
      timezone: event.timezone,
      ...localFields,
      location: event.location ?? null,
      description: event.description ?? null,
      status: event.status,
      firstScore: event.firstScore ?? null,
      secondScore: event.secondScore ?? null,
      isActive: true,
      sourceMissingSince: null,
      sourceUpdatedAt: event.sourceUpdatedAt
        ? admin.firestore.Timestamp.fromDate(event.sourceUpdatedAt)
        : null,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(upsert.kind === "added" ? { createdAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
    });
  }
  for (const removal of reconciliation.removals) {
    await addWrite(events.doc(removal.id), {
      sourceSeasonId: removal.sourceSeasonId,
      isActive: false,
      status: "removed",
      sourceMissingSince: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await commit();
}

async function writeSyncState(orgId: string, data: FirebaseFirestore.DocumentData): Promise<void> {
  await db.collection("organizations").doc(orgId).collection("scheduleSync").doc("state")
    .set({ ...data, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
}

async function persistDiscoveredRouting(
  orgId: string,
  prepared: PreparedScheduleSource,
): Promise<void> {
  const batch = db.batch();
  const organization = db.collection("organizations").doc(orgId);
  batch.update(organization, {
    "scheduleIntegration.seasonId": prepared.integration.seasonId,
    "scheduleIntegration.divisionIds": prepared.integration.divisionIds,
    "scheduleIntegration.autoDiscoverSeason": true,
    "scheduleIntegration.lastDiscoveredAt": admin.firestore.FieldValue.serverTimestamp(),
    "scheduleIntegration.updatedAt": admin.firestore.FieldValue.serverTimestamp(),
    "scheduleIntegration.updatedBy": "automatic-season-discovery",
  });
  for (const team of prepared.teams) {
    const reference = organization.collection("leagues").doc(team.leagueId)
      .collection("hubs").doc(team.hubId).collection("teams").doc(team.id);
    batch.update(reference, {
      sourceTeamId: team.sourceTeamId,
      sourceDivisionId: team.sourceDivisionId,
      sourceRoutingUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      sourceRoutingUpdatedBy: "automatic-season-discovery",
    });
  }
  await batch.commit();
}

// Scheduler and admin requests share this lease. The provider budget ends
// well before the function timeout. A killed invocation cannot hold it forever.
async function startRefresh(orgId: string, running: FirebaseFirestore.DocumentData): Promise<number | undefined> {
  if (orgId !== jphlOrganization) {
    await writeSyncState(orgId, running);
    return undefined;
  }
  const ref = db.collection("organizations").doc(orgId).collection("scheduleSync").doc("state");
  return db.runTransaction(async (tx) => {
    const state = (await tx.get(ref)).data() ?? {};
    const now = Date.now();
    if (jphlBusy(state, now)) {
      throw new HttpsError("resource-exhausted", "JPHL sync is already running or paused. The current schedule remains available.");
    }
    const lease = now + 600_000;
    tx.set(ref, {
      ...running,
      rampLeaseUntilMs: lease,
      rampResumeAtMs: admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return lease;
  });
}

async function finishRefresh(orgId: string, lease: number | undefined, data: FirebaseFirestore.DocumentData) {
  if (lease === undefined) return writeSyncState(orgId, data);
  const ref = db.collection("organizations").doc(orgId).collection("scheduleSync").doc("state");
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).get("rampLeaseUntilMs") !== lease) {
      throw new Error("JPHL synchronization was superseded.");
    }
    tx.set(ref, {
      ...data,
      rampLeaseUntilMs: admin.firestore.FieldValue.delete(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

export async function synchronizeOrganizationSchedule(orgId: string): Promise<ScheduleSyncResult> {
  if (isRefBuddyPortalOrganization(orgId)) {
    throw new Error("This organization uses Ref Buddy schedules.");
  }
  const organization = await db.collection("organizations").doc(orgId).get();
  if (!organization.exists) throw new Error("Organization was not found.");
  const integration = integrationFromOrg(organization.data() ?? {});
  if (!integration) throw new Error("RAMP schedule integration is not enabled or is incomplete.");

  const lease = await startRefresh(orgId, {
    status: "running",
    message: "Refreshing RAMP game schedules.",
    lastAttemptAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  try {
    const pace = lease === undefined ? undefined : new JphlPace();
    const configuredTeams = await loadSourceTeams(orgId, integration);
    if (configuredTeams.length === 0) throw new Error("No League Hub teams are configured for RAMP.");
    const prepared = await prepareScheduleSource(integration, configuredTeams, pace);
    const effectiveIntegration = prepared.integration;
    const teams = prepared.teams;
    const feedResults = prepared.feedMode === "association"
      ? [await fetchAssociationFeed(effectiveIntegration, configuredTeams, pace)]
      : await fetchFeeds(effectiveIntegration, teams, pace);
    const guests = prepared.discoveryStatus === "warning"
      ? guestFallbacks(orgId, effectiveIntegration, configuredTeams) : [];
    const guestFeeds: FeedResult[] = [];
    for (const guest of guests) {
      const feed = await fetchTeamFeed(effectiveIntegration, guest, pace);
      if (feed.error) {
        guestFeeds.push(feed);
        continue;
      }
      try {
        guestFeeds.push({ ...feed, events: guestGames(guest, feed.events) });
      } catch {
        guestFeeds.push({ ...feed, events: [], error: "Guest feed identity or coverage could not be verified." });
      }
    }
    const results = [...feedResults, ...guestFeeds];
    const failures = results.filter((result) => result.error);
    const unroutableTeams = prepared.unroutableTeams.filter((team) =>
      !guests.some((guest) => guest.id === team.id));
    // Filter before aggregating. Dropping a team from an aggregated event
    // would also discard valid coverage contributed by a different feed.
    const excluded = new Set<string>();
    const incoming = aggregateEvents(!pace || prepared.feedMode === "association" ? feedResults :
      feedResults.map((feed) => ({
        ...feed,
        events: feed.events.filter((event) => {
          if (!unrelatedJphlCalendar(orgId, effectiveIntegration, feed.team, event)) return true;
          excluded.add(event.sourceUid);
          return false;
        }),
      })));
    // If this was the only source of a game, keep the published schedule.
    const missing = new Set([...excluded].map(uid => uid.replace(/@rampinteractive\.com$/, "")));
    const available = new Set<string>();
    if (missing.size) {
      for (const event of incoming) {
        available.add(event.sourceUid);
        missing.delete(event.sourceUid.replace(/@rampinteractive\.com$/, ""));
      }
    }
    const missingRoute = missing.size > 0;
    // Legacy records predate sourceSeasonId and belong to the season that was
    // persisted before discovery began, never a newly discovered season.
    const existing = await loadExistingEvents(orgId, integration.legacySourceSeasonId);
    const activeExisting = existing.filter((event) =>
      event.isActive && event.sourceSeasonId === effectiveIntegration.seasonId,
    );
    const suspiciousDrop = isSuspiciousScheduleDrop(activeExisting.length, incoming.length);
    const removalsSkipped = missingRoute || guests.length > 0 || failures.length > 0 || unroutableTeams.length > 0 || suspiciousDrop;
    const { migrations, primary } = splitGuestMigrations(existing, incoming, effectiveIntegration.seasonId);
    const candidates = existing.filter((row) => !row.guestOnly && !missingJphlIdentity(row, missing, available));
    const reconciliation = reconcileSchedule(candidates, primary, {
      sourceSeasonId: effectiveIntegration.seasonId,
      allowRemovals: !removalsSkipped,
      preserveExistingScope: removalsSkipped,
    });
    const guestHolds = supplementGuests(reconciliation, existing, [
      ...migrations, ...guestFeeds.flatMap((feed) => feed.events),
    ]);
    pace?.checkTime();
    await writeReconciliation(orgId, reconciliation);

    const routingAutoUpdated = !missingRoute && prepared.discoveryStatus === "matched" &&
      prepared.changed && failures.length === 0 && unroutableTeams.length === 0;
    if (routingAutoUpdated) await persistDiscoveredRouting(orgId, prepared);
    const seasonAutoUpdated = routingAutoUpdated &&
      effectiveIntegration.seasonId !== integration.seasonId;

    const discoveryWarning = prepared.discoveryStatus === "warning";
    const status = removalsSkipped || discoveryWarning || guestHolds > 0 ? "warning" : "ok";
    const summary = unroutableTeams.length > 0
      ? `${unroutableTeams.length} team${unroutableTeams.length === 1 ? " is" : "s are"} missing fallback routes; missing games were preserved. ${prepared.discoveryMessage}`
      : failures.length > 0
      ? `${failures.length} team feed${failures.length === 1 ? "" : "s"} failed; missing games were preserved.`
      : missingRoute
        ? "An unrelated team calendar was the only route for a game. Missing games were preserved."
      : suspiciousDrop
        ? "The feed returned an unusually small schedule; missing games were preserved."
        : discoveryWarning
          ? prepared.discoveryMessage
          : seasonAutoUpdated
            ? `Detected and synchronized JPHL season ${effectiveIntegration.seasonId} automatically.`
            : "RAMP game schedules are up to date.";
    const message = guests.length > 0 || guestHolds > 0
      ? summary + " Checked " + guests.length + " supplemental calendars. Held " + guestHolds +
        " conflicting game IDs." + (removalsSkipped ? " Missing games were preserved." : "")
      : summary;
    const result: ScheduleSyncResult = {
      status,
      message,
      sourceSeasonId: effectiveIntegration.seasonId,
      seasonDiscoveryStatus: prepared.discoveryStatus,
      seasonDiscoveryMessage: prepared.discoveryMessage,
      ...(prepared.discovery?.discoveredSeasonId
        ? { discoveredSeasonId: prepared.discovery.discoveredSeasonId }
        : {}),
      seasonAutoUpdated,
      teamFeedsTotal: results.length + unroutableTeams.length,
      teamFeedsSucceeded: results.length - failures.length,
      teamFeedsFailed: failures.length + unroutableTeams.length,
      eventCount: reconciliation.upserts.length,
      ...reconciliation.counts,
      removalsSkipped,
    };
    await finishRefresh(orgId, lease, {
      ...result,
      lastSuccessAt: admin.firestore.FieldValue.serverTimestamp(),
      failedTeams: [
        ...failures.map((result) => ({
          teamId: result.team.id,
          teamName: result.team.name,
          error: result.error,
        })),
        ...unroutableTeams.map((team) => ({
          teamId: team.id,
          teamName: team.name,
          error: "No fallback RAMP team or division route is configured.",
        })),
      ].slice(0, 20),
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof RampPause) {
      await finishRefresh(orgId, lease, {
        status: "warning",
        message,
        removalsSkipped: true,
        ...(error.resumeAtMs ? { rampResumeAtMs: error.resumeAtMs } : {}),
      });
      throw new HttpsError("resource-exhausted", message);
    }
    await finishRefresh(orgId, lease, { status: "error", message });
    throw error;
  }
}

export const syncRampSchedules = onSchedule({
  ...syncRuntime,
  schedule: "every 6 hours",
  retryCount: 1,
}, async () => {
  const organizations = await db.collection("organizations").get();
  const configured = organizations.docs.filter((organization) =>
    !isRefBuddyPortalOrganization(organization.id) && integrationFromOrg(organization.data()) != null,
  );
  const results = await Promise.allSettled(configured.map((organization) =>
    synchronizeOrganizationSchedule(organization.id),
  ));
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      logger.error("RAMP schedule sync failed", {
        orgId: configured[index].id,
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  });
});
