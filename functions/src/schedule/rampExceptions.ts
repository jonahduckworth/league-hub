import type { IncomingScheduleEvent } from "./rampLogic";
import { jphlOrganization } from "./rampPace";

// The division calendar confirms these nine pairings. A stale team calendar
// must not reattach a third team's audience when its own team isn't playing.
// Any different pairing, season, division or calendar uses ordinary routing.
const unrelatedCalendars = [
  ["2017245", "Velocity HA", "Oxford Sabres", "398242", "EPIC Hockey Academy"],
  ["2017260", "EPIC Hockey Academy", "Barrie HTI Stars", "398245", "Langley HA"],
  ["2017264", "Langley HA", "Oxford Sabres", "398242", "EPIC Hockey Academy"],
  ["2017266", "Titans Hockey Union", "EPIC Hockey Academy", "398245", "Langley HA"],
  ["2076597", "Oxford Sabres", "Velocity HA", "398242", "EPIC Hockey Academy"],
  ["2076600", "Velocity HA", "Wolves Hockey Club", "398242", "EPIC Hockey Academy"],
  ["2013194", "Surrey Eagles Hockey Academy", "Langley HA", "398241", "Cowichan Jr Capitals"],
  ["2013158", "Cowichan Jr Capitals", "Okanagan HC", "399986", "Velocity HA"],
  ["2013197", "Cowichan Jr Capitals", "Coquitlam HC", "399986", "Velocity HA"],
] as const;

export function unrelatedJphlCalendar(
  orgId: string,
  source: { baseUrl: string; associationId: string; seasonId: string; divisionIds: Record<string, string> },
  team: { sourceTeamId?: string; sourceDivisionId?: string; name: string; ageGroup?: string },
  event: Pick<IncomingScheduleEvent, "sourceSeasonId" | "sourceUid" | "division" | "firstTeamName" | "secondTeamName">,
): boolean {
  if (orgId !== jphlOrganization || source.baseUrl !== "https://juniorprospectshockeyleague.com" ||
      source.associationId !== "2888" || source.seasonId !== "14553" || source.divisionIds["18U"] !== "16622" ||
      event.sourceSeasonId !== "14553" || team.ageGroup !== "18U" ||
      team.sourceDivisionId !== "16622" || event.division !== "18U AAA") return false;

  return unrelatedCalendars.some(([id, first, second, calendar, name]) =>
    team.sourceTeamId === calendar && team.name === "18U AAA - " + name &&
    (event.sourceUid === "leaguegame-" + id || event.sourceUid === "leaguegame-" + id + "@rampinteractive.com") &&
    event.firstTeamName === "18U AAA - " + first && event.secondTeamName === "18U AAA - " + second);
}

// Disabling removals alone still permits fuzzy replacement. Reserve missing
// calendar identities, including historical aliases, until a trusted primary
// feed returns. Verified supplemental feeds continue to use exact matching.
export function missingJphlIdentity(
  row: { sourceUid: string; previousSourceUids: string[] },
  missing: ReadonlySet<string>,
  available: ReadonlySet<string>,
): boolean {
  if (!missing.size) return false;
  const keys = [row.sourceUid, ...row.previousSourceUids];
  if (keys.some(uid => available.has(uid))) return false;
  return keys.some(uid =>
    missing.has(uid.replace(/@rampinteractive\.com$/, "")));
}
