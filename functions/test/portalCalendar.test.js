const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { authenticate, groups, project, reconcile } = require("../lib/schedule/portalCalendar");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const now = 1798822800;
const team = (hubName, name, id) => ({ league: "hsl", hub: hubName, hubName, name, id });
const teams = [team("2017", "Stars", "a"), team("2017 Major", "Knights", "b"), team("2016", "Stars", "c")];
const game = {
  uid: "leaguegame-2021100",
  divisions: ["32763", "28374"],
  division: "2017",
  first: "Stars",
  second: "Knights",
  location: "Ice Centre, AB",
  zone: "America/Edmonton",
  start: Date.parse("2026-12-27T19:00Z") / 1000,
  end: Date.parse("2026-12-27T21:00Z") / 1000,
  localStart: "2026-12-27T12:00",
  localEnd: "2026-12-27T14:00",
  scores: [0, 2],
};
function event(overrides = {}, roster = teams) {
  return project("hsl", "13952", { ...game, ...overrides }, roster, now);
}
function packet() {
  const divisions = Object.keys(groups.fsl);
  const games = Array.from({ length: 720 }, (_, i) => ({
    uid: "leaguegame-" + (2050000 + i),
    divisions: [divisions[i % 6]],
  }));
  return {
    schema: "refbuddy.calendar.v1",
    brand: "fsl",
    season: "14113",
    issued: now,
    captured: now - 60,
    games,
    counts: Object.fromEntries(divisions.map((d) => [d, 120])),
    held: [],
    preview: true,
  };
}
function signed(s, at = now, domain = "refbuddy-leaguehub-calendar-v1\0", pin = publicKey) {
  const b = Buffer.from(JSON.stringify(s));
  const signature = sign(null, Buffer.concat([Buffer.from(domain), b]), privateKey).toString("base64");
  return authenticate(b, signature, at, pin);
}
test("only signed, fresh, complete snapshots for the correct season", () => {
  const s = packet();
  assert.equal(signed(s).games.length, 720);
  assert.throws(() => signed(s, now, "other"));
  assert.throws(() => signed(s, now, undefined, generateKeyPairSync("ed25519").publicKey));
  for (const fields of [
    { brand: "jphl" },
    { season: "13952" },
    { counts: {} },
    { issued: now + 50 },
    { issued: now - 300 },
    { captured: now - 21601 },
    { held: [s.games[1].uid] },
    { preview: 1 },
  ])
    assert.throws(() => signed({ ...s, ...fields }));
  s.games[0].uid = s.games[1].uid;
  assert.throws(() => signed(s));
});
test("cross-listed fixture binds each team only once, retaining a shutout and local time", () => {
  const row = event();
  assert.deepEqual(row.event.teamIds, ["a", "b"]);
  assert.equal(row.event.firstScore, 0);
  assert.equal(row.event.localStartTime, "12:00");
  assert.equal(row.event.status, "final");
  assert.equal(row.event.sourceGameId, "2021100");
  assert.equal(row.event.startsAt.toISOString(), "2026-12-27T19:00:00.000Z");
});
test("visitors remain named without granting another hub schedule visibility", () => {
  const row = event({ divisions: ["32763"] });
  assert.equal(row.event.secondTeamId, null);
  assert.deepEqual(row.event.teamIds, ["a"]);
  assert.equal(row.event.secondTeamName, "Knights");
  assert.throws(() => event({}, [...teams, teams[0]]));
  assert.throws(() => event({}, []));
});
test("hold conflicting locations, bad scores, times and divisions", () => {
  for (const patch of [
    { zone: "unknown" },
    { location: "" },
    { localStart: "2026-12-27T03:00" },
    { scores: [1] },
    { scores: [1, -2] },
    { first: "Knights" },
    { divisions: ["32763", "32764"] },
    { division: "2016" },
    { end: game.start },
    { uid: "../foo" },
  ])
    assert.throws(() => event(patch));
});
test("repeat observations are idempotent and prior scores survive partial data", () => {
  const row = event();
  const existing = new Map([[row.id, { ...row.event, portalHash: row.hash }]]);
  assert.equal(reconcile([row], existing).changed.length, 0);
  assert.equal(reconcile([], existing).missing, 1);
  assert.equal(reconcile([event({ scores: null })], existing).protectedFinals, 1);
  assert.equal(reconcile([event({ scores: [1, 2] })], existing).changed.length, 1);
  assert.throws(() => reconcile([row], new Map([[row.id, { ...row.event, source: "ramp" }]])));
});

test("do not coerce signed lists into scalar identifiers or clock strings", () => {
  const s = packet();
  assert.throws(() => signed({ ...s, held: [["leaguegame-1234567"]] }));
  s.games[0].uid = [s.games[0].uid];
  assert.throws(() => signed(s));
  for (const key of ["zone", "uid", "localStart", "localEnd"])
    assert.throws(() => event({ [key]: [game[key]] }));
  assert.throws(() => event({ divisions: [["32763"], "28374"] }));
});
