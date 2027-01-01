import { createHash, createPublicKey, verify, KeyObject } from "node:crypto";

const key = createPublicKey({
  key: Buffer.from("MCowBQYDK2VwAyEAsw/pwGnWeb10iFDyvGIsYBED6u1ULmDFLEyoKHav3+U=", "base64"),
  format: "der",
  type: "spki",
});

export function requireCalendar(valid: unknown): asserts valid {
  if (!valid) throw new Error("Portal calendar held");
}

export const groups = {
  hsl: {
    "23371": "2014 Major",
    "23373": "2015 Major",
    "23374": "2016 Major",
    "28373": "2015",
    "28374": "2017 Major",
    "32761": "2014 AAA",
    "32762": "2016",
    "32763": "2017",
    "32764": "2018",
    "32765": "2018 Major",
    "37782": "2015 AAA",
    "37783": "2019 Major",
  },
  fsl: {
    "28312": "14U AA",
    "28314": "12U AAA",
    "32932": "16U AA",
    "38221": "14U AAA",
    "38222": "16U AAA",
    "38223": "19U AAA",
  },
};
type Brand = keyof typeof groups;
type Game = {
  uid: string;
  divisions: string[];
  division: string;
  first: string;
  second: string;
  location: string;
  zone: string;
  start: number;
  end: number;
  localStart: string;
  localEnd: string;
  scores: [number, number] | null;
};
type Snapshot = {
  brand: Brand;
  season: string;
  captured: number;
  issued: number;
  preview: boolean;
  schema: string;
  counts: Record<string, number>;
  games: Game[];
  held: string[];
};
export type Team = { league: string; hub: string; hubName: string; id: string; name: string };
const id = /^leaguegame-[0-9]{7,10}$/;
export const expired = (s: Snapshot, now: number) =>
  s.issued > now + 30 || s.issued < now - 240 || s.captured > s.issued || s.captured < now - 21600;

export function authenticate(
  raw: Buffer,
  signature: string,
  now: number,
  publicKey: KeyObject = key,
): Snapshot {
  requireCalendar(raw.length < 2500000 && /^[a-zA-Z0-9+/]{86}==$/.test(signature));
  requireCalendar(
    verify(
      null,
      Buffer.concat([Buffer.from("refbuddy-leaguehub-calendar-v1\0"), raw]),
      publicKey,
      Buffer.from(signature, "base64"),
    ),
  );
  const s: Snapshot = JSON.parse(raw.toString("utf8"));
  requireCalendar(
    s.schema === "refbuddy.calendar.v1" &&
      (s.brand === "hsl" || s.brand === "fsl") &&
      s.season === (s.brand === "hsl" ? "13952" : "14113") &&
      typeof s.preview === "boolean" &&
      Number.isSafeInteger(s.issued) &&
      Number.isSafeInteger(s.captured) &&
      !expired(s, now),
  );
  requireCalendar(
    Array.isArray(s.games) &&
      Array.isArray(s.held) &&
      s.held.every((v) => typeof v === "string" && id.test(v)) &&
      s.games.every(
        (g) =>
          typeof g.uid === "string" &&
          id.test(g.uid) &&
          Array.isArray(g.divisions) &&
          g.divisions.every((d) => typeof d === "string"),
      ) &&
      s.games.length >= (s.brand === "hsl" ? 1800 : 700) &&
      s.games.length <= 2600 &&
      s.held.length <= 100 &&
      new Set([...s.games.map((g) => g.uid), ...s.held]).size === s.games.length + s.held.length,
  );
  const keys = Object.keys(groups[s.brand]);
  requireCalendar(
    Object.keys(s.counts).length === keys.length &&
      keys.every(
        (k) =>
          Number.isSafeInteger(s.counts[k]) &&
          s.counts[k] > 0 &&
          s.counts[k] === s.games.filter((g) => g.divisions.includes(k)).length,
      ),
  );
  return s;
}

export function checksum(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function text(value: string) {
  requireCalendar(
    typeof value === "string" &&
      value.trim() === value &&
      value.length >= 1 &&
      value.length <= 300 &&
      !/\p{C}/u.test(value),
  );
  return value;
}

export function project(brand: Brand, season: string, game: Game, teams: Team[], captured: number) {
  const roster: Record<string, string> = groups[brand];
  const divisions = game.divisions.map((d) => roster[d]);
  requireCalendar(
    typeof game.uid === "string" &&
      id.test(game.uid) &&
      game.divisions.every((d) => typeof d === "string") &&
      divisions.includes(game.division) &&
      (divisions.length === 1 || (brand === "hsl" && [...game.divisions].sort().join(",") === "28374,32763")),
  );
  const names = [text(game.first), text(game.second)];
  requireCalendar(names[0] !== names[1]);
  const matches = names.map((name) => {
    const possible = teams.filter((t) => divisions.includes(t.hubName) && t.name.trim() === name);
    requireCalendar(possible.length <= 1);
    return possible[0];
  });
  const linked = matches.filter((t): t is Team => !!t);
  // A guest can appear by name. Never acquire another team's identity by fuzzy matching.
  requireCalendar(
    linked.length > 0 && (divisions.length === 1 || new Set(linked.map((t) => t.hub)).size === 2),
  );
  requireCalendar(
    Number.isSafeInteger(game.start) &&
      Number.isSafeInteger(game.end) &&
      game.start >= Date.UTC(2026, 7, 1) / 1000 &&
      game.end < Date.UTC(2027, 7, 1) / 1000 &&
      game.end - game.start >= 1800 &&
      game.end - game.start <= 14400 &&
      typeof game.zone === "string" &&
      /^America\/(Edmonton|Vancouver|Regina|Toronto|Winnipeg)$/.test(game.zone),
  );
  // Use the producer's pinned rink timezone database rather than the Node host's version.
  for (const [stamp, epoch] of [
    [game.localStart, game.start],
    [game.localEnd, game.end],
  ] as const) {
    const offset = epoch - Date.parse(stamp + ":00Z") / 1000;
    requireCalendar(
      typeof stamp === "string" &&
        /^202[67]-\d\d-\d\dT\d\d:\d\d$/.test(stamp) &&
        [4, 5, 6, 7, 8].includes(offset / 3600),
    );
  }
  const final = game.scores !== null;
  if (final)
    requireCalendar(
      game.start < captured &&
        Array.isArray(game.scores) &&
        game.scores.length === 2 &&
        game.scores.every((v) => Number.isSafeInteger(v) && v >= 0 && v < 100),
    );
  const event = {
    orgId: "silent-ice-" + brand,
    source: "ref_buddy",
    sourceSeasonId: season,
    sourceUid: game.uid,
    sourceGameId: game.uid.slice(11),
    division: text(game.division),
    firstTeamName: names[0],
    secondTeamName: names[1],
    firstTeamId: matches[0]?.id ?? null,
    secondTeamId: matches[1]?.id ?? null,
    teamIds: linked.map((t) => t.id),
    leagueIds: [...new Set(linked.map((t) => t.league))],
    hubIds: [...new Set(linked.map((t) => t.hub))],
    title: names.join(" vs "),
    location: text(game.location),
    timezone: game.zone,
    localDate: game.localStart.slice(0, 10),
    localStartTime: game.localStart.slice(11),
    localEndTime: game.localEnd.slice(11),
    startsAt: new Date(game.start * 1000),
    endsAt: new Date(game.end * 1000),
    firstScore: game.scores?.[0] ?? null,
    secondScore: game.scores?.[1] ?? null,
    status: final ? "final" : "scheduled",
    isActive: true,
  };
  return { id: "rb-" + game.uid, event, hash: checksum(event) };
}

export function reconcile(
  incoming: ReturnType<typeof project>[],
  existing: Map<string, Record<string, unknown>>,
) {
  const changed = [],
    missing = new Set(existing.keys());
  let protectedFinals = 0;
  for (const item of incoming) {
    const old = existing.get(item.id);
    missing.delete(item.id);
    if (old) {
      requireCalendar(
        old.source === "ref_buddy" &&
          old.sourceSeasonId === item.event.sourceSeasonId &&
          old.sourceUid === item.event.sourceUid &&
          old.orgId === item.event.orgId,
      );
      if (
        old.status === "final" &&
        (item.event.status !== "final" ||
          old.firstTeamName !== item.event.firstTeamName ||
          old.secondTeamName !== item.event.secondTeamName)
      ) {
        protectedFinals++;
        continue;
      }
      if (old.portalHash === item.hash) continue;
    }
    changed.push(item);
  }
  return { changed, protectedFinals, missing: missing.size };
}
