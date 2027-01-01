import {
  ExistingScheduleEvent,
  IncomingScheduleEvent,
  ReconciliationResult,
  reconcileSchedule,
} from "./rampLogic";
import { ScheduleScopeTeam } from "./rampScope";

// The 2026/27 18U public directory omits visiting clubs and shortens one
// school name. These four calendars were verified against official game
// pages in division 16622. They do not authorize discovering another season.
const guestRoutes = [
  ["18U AAA - Montreal Ravens", "409342", "Montreal Ravens"],
  ["Ste. Cecile Stallions", "401914", "Ste. Cecile Academy"],
  ["18U AAA - MacLachlan College Mariners", "400960", "MacLachlan College"],
  ["18U AAA - Oxford Sabres", "400103", "Oxford Sabres"],
] as const;
type Guest = ScheduleScopeTeam & {
  sourceTeamId: string;
  sourceDivisionId: string;
  calendarName: string;
};

export function guestFallbacks(
  orgId: string,
  source: { baseUrl: string; associationId: string; seasonId: string; divisionIds: Record<string, string> },
  teams: (ScheduleScopeTeam & { sourceTeamId?: string; sourceDivisionId?: string })[],
): Guest[] {
  if (orgId !== "JMl7VkKm9tAADBaxxdiI" || source.associationId !== "2888" ||
      source.seasonId !== "14553" || source.divisionIds["18U"] !== "16622" ||
      source.baseUrl !== "https://juniorprospectshockeyleague.com") return [];
  const result: Guest[] = [];
  for (const [name, sourceTeamId, calendarName] of guestRoutes) {
    const matches = teams.filter((team) => team.name === name && team.ageGroup === "18U");
    if (matches.length !== 1 || matches[0].sourceTeamId ||
        matches[0].sourceDivisionId !== "16622" ||
        teams.some((team) => team.sourceTeamId === sourceTeamId)) continue;
    result.push({ ...matches[0], sourceTeamId, sourceDivisionId: "16622", calendarName });
  }
  return result;
}

function side(name: string, guest: Guest): boolean {
  // Tournament summaries may include the division before the team label.
  const label = name.replace(/^18U AAA:\s*/, "");
  return label === "18U AAA - " + guest.calendarName ||
    (guest.sourceTeamId === "400103" && label === "18U AAA - Oxford");
}

export function guestGames(guest: Guest, games: IncomingScheduleEvent[]): IncomingScheduleEvent[] {
  const result: IncomingScheduleEvent[] = [];
  const seen = new Set<string>();
  for (const game of games) {
    const first = side(game.firstTeamName, guest);
    const second = side(game.secondTeamName, guest);
    // Numbered tournament slots are not proof of a team identity.
    if (!first && !second && /^tournamentgame-/.test(game.sourceUid) &&
        /^18U AAA: 18U AAA - \d+$/.test(game.firstTeamName) &&
        /^18U AAA - \d+$/.test(game.secondTeamName)) continue;
    if (game.sourceSeasonId !== "14553" || first === second ||
        !/^(league|tournament)game-\d+(@rampinteractive\.com)?$/.test(game.sourceUid) ||
        seen.has(game.sourceUid)) throw new Error("Unverified JPHL guest calendar.");
    seen.add(game.sourceUid);
    result.push({
      ...game,
      firstTeamId: first ? guest.id : undefined,
      secondTeamId: second ? guest.id : undefined,
      teamIds: [guest.id], hubIds: [guest.hubId], leagueIds: [guest.leagueId],
    });
  }
  if (!result.length) throw new Error("No verified JPHL guest fixtures.");
  return result;
}

function canonical(uid: string): string {
  return uid.replace(/@rampinteractive\.com$/, "");
}

// Recheck every primary UID that collides with a previous supplemental
// record, including suffix variants. None may go through fuzzy replacement.
export function splitGuestMigrations(
  existing: ExistingScheduleEvent[], incoming: IncomingScheduleEvent[], season: string,
) {
  const ids = new Set(existing.filter((x) => x.guestOnly && x.sourceSeasonId === season)
    .flatMap((x) => [x.sourceUid, ...x.previousSourceUids].map(canonical)));
  const migrations: IncomingScheduleEvent[] = [];
  const primary: IncomingScheduleEvent[] = [];
  for (const row of incoming) {
    (ids.has(canonical(row.sourceUid)) ? migrations : primary).push(row);
  }
  return { migrations, primary };
}

function identical(first: IncomingScheduleEvent, second: IncomingScheduleEvent): boolean {
  return first.startsAt.getTime() === second.startsAt.getTime() &&
    first.endsAt.getTime() === second.endsAt.getTime() &&
    first.firstTeamName === second.firstTeamName && first.secondTeamName === second.secondTeamName &&
    first.firstScore === second.firstScore && first.secondScore === second.secondScore &&
    first.status === second.status && first.location === second.location;
}

// Reconcile normal routes first. A supplemental calendar cannot authorize
// removals, reuse an old fixture ID by proximity, or displace a score.
export function supplementGuests(
  plan: ReconciliationResult,
  existing: ExistingScheduleEvent[],
  games: IncomingScheduleEvent[],
): number {
  const groups = new Map<string, IncomingScheduleEvent[]>();
  for (const game of games) {
    const id = canonical(game.sourceUid);
    groups.set(id, [...(groups.get(id) ?? []), game]);
  }
  let held = 0;
  for (const [id, rows] of groups) {
    const first = rows[0];
    const matches = existing.filter((event) => event.sourceSeasonId === first.sourceSeasonId &&
      [event.sourceUid, ...event.previousSourceUids].some((uid) => canonical(uid) === id));
    const primary = plan.upserts.filter((x) => canonical(x.event.sourceUid) === id);
    const prior = matches[0];
    const shared = primary[0];
    if (first.sourceSeasonId !== "14553" || matches.length > 1 || primary.length > 1 ||
        rows.some((row) => row.sourceSeasonId !== first.sourceSeasonId || !identical(first, row)) ||
        (prior && (!prior.isActive || canonical(prior.sourceUid) !== id ||
          prior.firstTeamName !== first.firstTeamName || prior.secondTeamName !== first.secondTeamName ||
          (shared ? prior.id !== shared.id : plan.upserts.some((x) => x.id === prior.id)))) ||
        (prior && !shared && (prior.startsAt.getTime() !== first.startsAt.getTime() ||
          (prior.status === "final" && (first.status !== "final" ||
            prior.firstScore !== first.firstScore || prior.secondScore !== first.secondScore)))) ||
        (shared && !identical(first, shared.event))) {
      held++;
      continue;
    }
    const base = shared?.event ?? first;
    const sources = [base, ...rows];
    const ids = (key: "firstTeamId" | "secondTeamId") =>
      new Set(sources.map((x) => x[key]).filter(Boolean));
    const sideConflict = (key: "firstTeamId" | "secondTeamId") => {
      const proposed = ids(key);
      const original = prior?.[key];
      return proposed.size > 1 || (original && proposed.size && !proposed.has(original));
    };
    if (sideConflict("firstTeamId") || sideConflict("secondTeamId")) {
      held++;
      continue;
    }
    const event = {
      ...base,
      firstTeamId: sources.find((x) => x.firstTeamId)?.firstTeamId,
      secondTeamId: sources.find((x) => x.secondTeamId)?.secondTeamId,
      teamIds: [...new Set(sources.flatMap((x) => x.teamIds))],
      hubIds: [...new Set(sources.flatMap((x) => x.hubIds))],
      leagueIds: [...new Set(sources.flatMap((x) => x.leagueIds))],
    };
    if (shared) {
      shared.event = event;
      continue;
    }
    const [addition] = reconcileSchedule(prior ? [prior] : [], [
      { ...event, sourceUid: prior?.sourceUid ?? event.sourceUid },
    ], { sourceSeasonId: first.sourceSeasonId, allowRemovals: false, preserveExistingScope: true }).upserts;
    if (plan.upserts.some((x) => x.id === addition.id) ||
        (!prior && existing.some((x) => x.id === addition.id))) {
      held++;
      continue;
    }
    addition.guestOnly = !prior || prior.guestOnly;
    plan.upserts.push(addition);
    plan.counts[addition.kind]++;
  }
  return held;
}
