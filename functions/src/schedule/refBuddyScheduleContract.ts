import { createHmac } from "node:crypto";

export const refBuddyScheduleSchema = "refbuddy.league_hub.schedule.v1";
export const refBuddyScheduleGameLimit = 400;
const refBuddyReadinessContract = "refbuddy.silent-ice.portal-readiness.v1";
const proofDigest = /^sha256:[0-9a-f]{64}$/;
const readinessMaxAgeMs = 15 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const snapshotMaxAgeMs = 5 * 60 * 1000;
const clockSkewMs = 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

export type PortalBrand = "hsl" | "fsl";

type TeamMapping = {
  sourceTeamId: string;
  leagueId: string;
  hubId: string;
  teamId: string;
};

export type ScheduleScope = {
  brand: PortalBrand;
  leagueId: string;
  seasonId: string;
  teamIds: string[];
  from: string;
  to: string;
};

export type ScheduleIntegration = {
  scope: ScheduleScope;
  mappings: TeamMapping[];
  minimumGameCount: number;
};

export class ScheduleHold extends Error {}

class RefBuddyFinalHold extends ScheduleHold {}

export function verifyScheduleWindowEvent(
  event: { source: unknown; sourceSeasonId: unknown; isActive: unknown },
  seasonId: string,
  inSnapshot: boolean,
): void {
  const active = event.isActive !== false;
  if (event.source !== "ref_buddy") {
    if (active) throw new ScheduleHold("Another schedule source already has active games in the approved window.");
    return;
  }
  if (event.sourceSeasonId !== seasonId) {
    if (active) throw new ScheduleHold("Another Ref Buddy season already has active games in the approved window.");
    return;
  }
  if (!inSnapshot) {
    throw new ScheduleHold("Ref Buddy omitted previously published games. The previous schedule was kept.");
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ScheduleHold("Invalid schedule payload.");
  }
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, max: number = 250): string {
  if (typeof value !== "string" || value.trim() !== value || !value || value.length > max) {
    throw new ScheduleHold("Invalid schedule field.");
  }
  return value;
}

function uuidString(value: unknown): string {
  const id = requiredString(value);
  if (!uuid.test(id) || id === "00000000-0000-0000-0000-000000000000") {
    throw new ScheduleHold("Invalid source identifier.");
  }
  return id;
}

function documentSegment(value: unknown): string {
  const id = requiredString(value);
  if (id.includes("/") || id === "." || id === ".." || /^__.*__$/.test(id)) {
    throw new ScheduleHold("Invalid League Hub identifier.");
  }
  return id;
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ScheduleHold("Invalid numeric schedule field.");
  }
  return value;
}

function instant(value: unknown): Date {
  const raw = requiredString(value);
  const date = new Date(raw);
  if (!isoInstant.test(raw) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 19) !== raw.slice(0, 19)) {
    throw new ScheduleHold("Invalid schedule timestamp.");
  }
  return date;
}

export function readScheduleIntegration(
  organization: Record<string, unknown>,
  brand: PortalBrand,
): ScheduleIntegration | undefined {
  const source = organization.refBuddyScheduleIntegration;
  if (organization.portalBrand !== brand || !source || typeof source !== "object") return undefined;
  const config = object(source);
  if (config.enabled !== true || config.schemaVersion !== refBuddyScheduleSchema || config.brand !== brand) {
    return undefined;
  }
  if (organization.scheduleIntegration &&
      object(organization.scheduleIntegration).enabled === true) {
    throw new ScheduleHold("The organization already has an active schedule writer.");
  }
  const from = instant(config.from);
  const to = instant(config.to);
  if (to <= from || to.getTime() - from.getTime() > 400 * dayMs) {
    throw new ScheduleHold("Invalid schedule coverage window.");
  }
  if (!Array.isArray(config.teamMappings) ||
      config.teamMappings.length === 0 || config.teamMappings.length > 250) {
    throw new ScheduleHold("Invalid schedule team mappings.");
  }
  const mappings = config.teamMappings.map((item) => {
    const mapping = object(item);
    // The legacy crew importer recognizes these keys in the same config and
    // writes to the same schedule IDs. Reject a mixed config before fetching.
    if ("refBuddyLeagueId" in mapping || "refBuddyTeamId" in mapping) {
      throw new ScheduleHold("Schedule mappings include legacy Ref Buddy writer fields.");
    }
    return {
      sourceTeamId: uuidString(mapping.sourceTeamId),
      leagueId: documentSegment(mapping.leagueId),
      hubId: documentSegment(mapping.hubId),
      teamId: documentSegment(mapping.teamId),
    };
  });
  const teamIds = [...new Set(mappings.map((item) => item.sourceTeamId))].sort();
  if (teamIds.length !== mappings.length || new Set(mappings.map((item) => item.teamId)).size !== mappings.length ||
      new Set(mappings.map((item) => item.leagueId)).size !== 1) {
    throw new ScheduleHold("Schedule team mappings are ambiguous.");
  }
  return {
    scope: {
      brand,
      leagueId: uuidString(config.sourceLeagueId),
      seasonId: uuidString(config.sourceSeasonId),
      teamIds,
      from: from.toISOString(),
      to: to.toISOString(),
    },
    mappings,
    minimumGameCount: integer(config.minimumGameCount, 1, refBuddyScheduleGameLimit),
  };
}

export function signedScheduleHeaders(secret: string, body: string, now: Date): Record<string, string> {
  if (!secret.trim()) throw new ScheduleHold("Schedule credentials are unavailable.");
  const timestamp = String(Math.floor(now.getTime() / 1000));
  return {
    "Content-Type": "application/json",
    "X-RefBuddy-Timestamp": timestamp,
    "X-RefBuddy-Signature": createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"),
  };
}

function sameScope(value: unknown, scope: ScheduleScope): boolean {
  const candidate = object(value);
  return candidate.brand === scope.brand && candidate.leagueId === scope.leagueId &&
    candidate.seasonId === scope.seasonId && instant(candidate.from).getTime() === Date.parse(scope.from) &&
    instant(candidate.to).getTime() === Date.parse(scope.to) && Array.isArray(candidate.teamIds) &&
    candidate.teamIds.length === scope.teamIds.length &&
    candidate.teamIds.every((id, index) => id === scope.teamIds[index]);
}

function localDateAndTime(date: Date, utcOffsetMinutes: unknown): { date: string; time: string } {
  // The pinned Ref Buddy observer attests IANA offsets for the two exact
  // canonical instants. Do not reinterpret them with the host ICU tzdb.
  const offset = integer(utcOffsetMinutes, -720, 840);
  const local = new Date(date.getTime() + offset * 60_000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}

function score(value: unknown): number | null {
  return value == null ? null : integer(value, 0, 999);
}

export function prepareScheduleSnapshot(value: unknown, config: ScheduleIntegration, now: Date) {
  const snapshot = object(value);
  if (snapshot.schemaVersion !== refBuddyScheduleSchema || !sameScope(snapshot.scope, config.scope) ||
      snapshot.complete !== true || !Array.isArray(snapshot.games) ||
      snapshot.games.length < config.minimumGameCount || snapshot.games.length > refBuddyScheduleGameLimit) {
    throw new ScheduleHold("Ref Buddy has not qualified the full requested schedule.");
  }
  const generatedAt = instant(snapshot.generatedAt);
  const sourceAsOf = instant(snapshot.sourceAsOf);
  const readiness = object(snapshot.readiness);
  const receiptSHA256 = requiredString(readiness.receiptSha256);
  const projectionSHA256 = requiredString(readiness.projectionSha256);
  const expiresAt = instant(readiness.expiresAt);
  if (readiness.contract !== refBuddyReadinessContract || !proofDigest.test(receiptSHA256) ||
      !proofDigest.test(projectionSHA256) || expiresAt <= now || expiresAt < generatedAt ||
      expiresAt.getTime() - generatedAt.getTime() > readinessMaxAgeMs) {
    throw new ScheduleHold("Ref Buddy private schedule readiness could not be verified.");
  }
  if (Date.parse(config.scope.to) <= now.getTime() ||
      generatedAt.getTime() > now.getTime() + clockSkewMs ||
      generatedAt.getTime() < now.getTime() - snapshotMaxAgeMs ||
      sourceAsOf > generatedAt || sourceAsOf.getTime() < now.getTime() - readinessMaxAgeMs) {
    throw new ScheduleHold("Ref Buddy schedule freshness could not be verified.");
  }
  const teams = new Map(config.mappings.map((mapping) => [mapping.sourceTeamId, mapping]));
  const seen = new Set<string>();
  const events = snapshot.games.map((raw: unknown) => {
    const game = object(raw);
    const sourceGameId = uuidString(game.id);
    const homeId = uuidString(game.homeTeamId);
    const awayId = uuidString(game.awayTeamId);
    const home = teams.get(homeId);
    const away = teams.get(awayId);
    if (!home || !away || homeId === awayId || seen.has(sourceGameId)) {
      throw new ScheduleHold("Ref Buddy schedule has an unmapped or duplicate game.");
    }
    seen.add(sourceGameId);
    const startsAt = instant(game.startsAt);
    const endsAt = instant(game.endsAt);
    if (startsAt.getTime() < Date.parse(config.scope.from) ||
        startsAt.getTime() >= Date.parse(config.scope.to) || endsAt <= startsAt ||
        endsAt.getTime() - startsAt.getTime() > dayMs) {
      throw new ScheduleHold("Ref Buddy game falls outside the approved schedule coverage.");
    }
    const lifecycle = game.status;
    if (lifecycle !== "scheduled" && lifecycle !== "final" &&
        lifecycle !== "cancelled" && lifecycle !== "postponed") {
      throw new ScheduleHold("Invalid canonical game status.");
    }
    const firstScore = score(game.homeScore);
    const secondScore = score(game.awayScore);
    if (lifecycle === "final" ? firstScore === null || secondScore === null : firstScore !== null || secondScore !== null) {
      throw new ScheduleHold("Ref Buddy result is incomplete or inconsistent.");
    }
    const firstTeamName = requiredString(game.homeTeamName);
    const secondTeamName = requiredString(game.awayTeamName);
    const timezone = requiredString(game.timezone);
    // Validate the IANA name without using this process's timezone rules to
    // derive an offset. The authorization record supplies the actual offsets.
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new ScheduleHold("Invalid event timezone.");
    }
    const localStart = localDateAndTime(startsAt, game.startOffsetMinutes);
    const localEnd = localDateAndTime(endsAt, game.endOffsetMinutes);
    const isActive = lifecycle === "scheduled" || lifecycle === "final";
    return {
      id: `refbuddy-${sourceGameId}`,
      source: "ref_buddy",
      sourceSeasonId: config.scope.seasonId,
      sourceUid: sourceGameId,
      sourceGameId,
      firstTeamId: home.teamId,
      secondTeamId: away.teamId,
      teamIds: [home.teamId, away.teamId],
      hubIds: [...new Set([home.hubId, away.hubId])],
      leagueIds: [home.leagueId],
      division: game.division == null ? null : requiredString(game.division),
      gameType: requiredString(game.gameType),
      title: `${firstTeamName} vs ${secondTeamName}`,
      firstTeamName,
      secondTeamName,
      startsAt,
      endsAt,
      timezone,
      localDate: localStart.date,
      localStartTime: localStart.time,
      localEndTime: localEnd.time,
      location: requiredString(game.venue),
      status: isActive ? lifecycle : "removed",
      sourceStatus: lifecycle,
      firstScore,
      secondScore,
      isActive,
    };
  });
  return { events, sourceAsOf, generatedAt, expiresAt, receiptSHA256, projectionSHA256 };
}

// v1 has no separately attested score retraction or score revision. Preserve
// a published final across an otherwise identical schedule-only refresh; hold
// conflicts instead of allowing schedule freshness to overwrite a score.
export function preserveRefBuddyResult(
  incoming: ReturnType<typeof prepareScheduleSnapshot>["events"][number],
  existing: unknown,
) {
  if (existing == null) return incoming;
  const prior = object(existing);
  const sameArray = (value: unknown, expected: string[]) =>
    Array.isArray(value) && value.length === expected.length &&
    value.every((item, index) => item === expected[index]);
  if (prior.source !== "ref_buddy" || prior.sourceSeasonId !== incoming.sourceSeasonId ||
      prior.sourceUid !== incoming.sourceUid || prior.sourceGameId !== incoming.sourceGameId ||
      prior.firstTeamId !== incoming.firstTeamId || prior.secondTeamId !== incoming.secondTeamId ||
      !sameArray(prior.teamIds, incoming.teamIds) || !sameArray(prior.hubIds, incoming.hubIds) ||
      !sameArray(prior.leagueIds, incoming.leagueIds)) {
    throw new ScheduleHold("Existing Ref Buddy game has conflicting source identity.");
  }
  if (prior.status !== "final") {
    if (prior.sourceStatus === "final") throw new ScheduleHold("Stored Ref Buddy result is inconsistent.");
    return incoming;
  }
  const firstScore = score(prior.firstScore);
  const secondScore = score(prior.secondScore);
  if (prior.isActive !== true || prior.sourceStatus !== "final" || firstScore === null || secondScore === null) {
    throw new ScheduleHold("Stored Ref Buddy result is incomplete.");
  }
  // Firestore stores timestamps as Timestamp, while offline contract tests use Date.
  const priorMillis = (value: unknown): number => {
    if (value instanceof Date) return value.getTime();
    if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
      return value.toMillis();
    }
    return Number.NaN;
  };
  if (priorMillis(prior.startsAt) !== incoming.startsAt.getTime() ||
      priorMillis(prior.endsAt) !== incoming.endsAt.getTime() ||
      prior.location !== incoming.location || prior.timezone !== incoming.timezone) {
    throw new ScheduleHold("Published Ref Buddy final has conflicting time or venue.");
  }
  if (incoming.status === "scheduled" && incoming.sourceStatus === "scheduled" &&
      incoming.firstScore === null && incoming.secondScore === null) {
    return {...incoming, status: "final" as const, sourceStatus: "final" as const, firstScore, secondScore};
  }
  if (incoming.status === "final" && incoming.firstScore === firstScore && incoming.secondScore === secondScore) {
    return incoming;
  }
  throw new RefBuddyFinalHold("Ref Buddy final correction or withdrawal needs separate score evidence.");
}

// Only score/withdrawal conflicts on an already-published, scoped final may
// be isolated. Every other hold still aborts the snapshot transaction.
export function planRefBuddyPublication(
  events: ReturnType<typeof prepareScheduleSnapshot>["events"],
  currentById: ReadonlyMap<string, unknown>,
  previouslyHeld: unknown,
) {
  const pending = new Set(Array.isArray(previouslyHeld) ? previouslyHeld : []);
  const publish: typeof events = [];
  const heldFinalIds: string[] = [];
  for (const event of events) {
    try {
      const next = preserveRefBuddyResult(event, currentById.get(event.id));
      // A refresh without a score is not evidence the dispute cleared.
      if (pending.has(event.id) && event.status === "scheduled" && next.status === "final") {
        heldFinalIds.push(event.id);
      } else {
        publish.push(next);
      }
    } catch (error: unknown) {
      if (!(error instanceof RefBuddyFinalHold)) throw error;
      heldFinalIds.push(event.id);
    }
  }
  return {publish, heldFinalIds};
}
