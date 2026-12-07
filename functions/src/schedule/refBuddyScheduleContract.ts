import { createHmac } from "node:crypto";
import moment from "moment-timezone";

export const refBuddyScheduleSchema = "refbuddy.league_hub.schedule.v1";
export const refBuddyScheduleGameLimit = 400;
const dayMs = 24 * 60 * 60 * 1000;
const sourceMaxAgeMs = 2 * 60 * 60 * 1000;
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
  defaultDurationMinutes: number;
};

export class ScheduleHold extends Error {}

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
    defaultDurationMinutes: integer(config.defaultDurationMinutes, 1, 240),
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

function localDateAndTime(date: Date, timeZone: string): { date: string; time: string } {
  // Use the locked IANA data across Node hosts. System ICU versions can
  // disagree about the November 2026 Canadian time changes.
  if (!moment.tz.zone(timeZone)) {
    throw new ScheduleHold("Invalid event timezone.");
  }
  const local = moment.tz(date, timeZone);
  return { date: local.format("YYYY-MM-DD"), time: local.format("HH:mm") };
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
  if (Date.parse(config.scope.to) <= now.getTime() ||
      generatedAt.getTime() > now.getTime() + clockSkewMs ||
      generatedAt.getTime() < now.getTime() - snapshotMaxAgeMs ||
      sourceAsOf > generatedAt || sourceAsOf.getTime() < now.getTime() - sourceMaxAgeMs) {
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
    const endsAt = game.endsAt == null
      ? new Date(startsAt.getTime() + config.defaultDurationMinutes * 60 * 1000)
      : instant(game.endsAt);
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
    const localStart = localDateAndTime(startsAt, timezone);
    const localEnd = localDateAndTime(endsAt, timezone);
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
  return { events, sourceAsOf, generatedAt };
}
