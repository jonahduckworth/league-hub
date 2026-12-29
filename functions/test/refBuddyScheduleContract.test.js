const assert = require("node:assert/strict");
const test = require("node:test");
const {
  prepareScheduleSnapshot,
  preserveRefBuddyResult,
  planRefBuddyPublication,
  readScheduleIntegration,
  refBuddyScheduleGameLimit,
  refBuddyScheduleSchema,
  signedScheduleHeaders,
  verifyScheduleWindowEvent,
} = require("../lib/schedule/refBuddyScheduleContract");
const {
  isRefBuddyPortalOrganization,
  refBuddyPortalOrganizations,
} = require("../lib/schedule/refBuddyPortalScope");

const identifiers = {
  league: "00000000-0000-4000-8000-000000000001",
  season: "00000000-0000-4000-8000-000000000002",
  home: "00000000-0000-4000-8000-000000000003",
  away: "00000000-0000-4000-8000-000000000004",
  game: "00000000-0000-4000-8000-000000000005",
};
const now = new Date("2026-11-29T18:00:00Z");

function organization() {
  return {
    portalBrand: "hsl",
    refBuddyScheduleIntegration: {
      brand: "hsl",
      enabled: true,
      schemaVersion: refBuddyScheduleSchema,
      sourceLeagueId: identifiers.league,
      sourceSeasonId: identifiers.season,
      from: "2026-11-01T00:00:00Z",
      to: "2027-04-01T00:00:00Z",
      minimumGameCount: 1,
      teamMappings: [
        {sourceTeamId: identifiers.away, leagueId: "hsl-league", hubId: "away-hub", teamId: "away-team"},
        {sourceTeamId: identifiers.home, leagueId: "hsl-league", hubId: "home-hub", teamId: "home-team"},
      ],
    },
  };
}

function snapshot(config) {
  return {
    schemaVersion: refBuddyScheduleSchema,
    scope: config.scope,
    complete: true,
    generatedAt: now.toISOString(),
    sourceAsOf: "2026-11-29T17:53:02.123456Z",
    readiness: {
      contract: "refbuddy.silent-ice.portal-readiness.v1",
      receiptSha256: "sha256:" + "a".repeat(64),
      projectionSha256: "sha256:" + "b".repeat(64),
      expiresAt: "2026-11-29T18:05:00Z",
    },
    games: [{
      id: identifiers.game,
      homeTeamId: identifiers.home,
      awayTeamId: identifiers.away,
      homeTeamName: "Home Hockey",
      awayTeamName: "Away Hockey",
      startsAt: "2026-11-30T05:30:00Z",
      endsAt: "2026-11-30T07:00:00Z",
      startOffsetMinutes: -360,
      endOffsetMinutes: -360,
      venue: "North Arena",
      timezone: "America/Edmonton",
      gameType: "regular",
      division: "2014 AAA",
      status: "scheduled",
    }],
  };
}

test("only the two exact Silent Ice portal org IDs are eligible for Ref Buddy", () => {
  assert.deepEqual(refBuddyPortalOrganizations, {
    "silent-ice-hsl": "hsl",
    "silent-ice-fsl": "fsl",
  });
  for (const id of ["jphl", "silent-ice-jphl", "hsl", "__proto__", "silent-ice-hsl-copy"]) {
    assert.equal(isRefBuddyPortalOrganization(id), false);
  }
  assert.equal(isRefBuddyPortalOrganization("silent-ice-hsl"), true);
  assert.equal(isRefBuddyPortalOrganization("silent-ice-fsl"), true);
});

test("requires explicit matching brand and enabled config without another schedule writer", () => {
  assert.equal(readScheduleIntegration({}, "hsl"), undefined);
  assert.equal(readScheduleIntegration(organization(), "fsl"), undefined);
  const disabled = organization();
  disabled.refBuddyScheduleIntegration.enabled = false;
  assert.equal(readScheduleIntegration(disabled, "hsl"), undefined);
  assert.throws(
    () => readScheduleIntegration({...organization(), scheduleIntegration: {provider: "ramp", enabled: true}}, "hsl"),
    /active schedule writer/,
  );
  const mappedTwice = organization();
  mappedTwice.refBuddyScheduleIntegration.teamMappings[1].teamId = "away-team";
  assert.throws(() => readScheduleIntegration(mappedTwice, "hsl"), /ambiguous/);
});

test("rejects a mixed mapping that could activate the legacy schedule writer", () => {
  for (const key of ["refBuddyLeagueId", "refBuddyTeamId"]) {
    const org = organization();
    org.refBuddyScheduleIntegration.teamMappings[0][key] = identifiers.home;
    assert.throws(() => readScheduleIntegration(org, "hsl"), /legacy Ref Buddy writer fields/);
  }
  const org = organization();
  org.refBuddyScheduleIntegration.teamMappings.forEach((mapping) => {
    mapping.refBuddyLeagueId = identifiers.league;
    mapping.refBuddyTeamId = mapping.sourceTeamId;
  });
  assert.throws(() => readScheduleIntegration(org, "hsl"), /legacy Ref Buddy writer fields/);
});

test("projects a canonical schedule into the existing mobile contract and no crew data", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  input.games[0].confirmedCrew = [{name: "Sensitive value"}];
  const {events} = prepareScheduleSnapshot(input, config, now);
  const [game] = events;
  assert.equal(game.id, "refbuddy-" + identifiers.game);
  assert.equal(game.sourceUid, identifiers.game);
  assert.deepEqual(game.teamIds, ["home-team", "away-team"]);
  assert.deepEqual(game.hubIds, ["home-hub", "away-hub"]);
  assert.deepEqual(game.leagueIds, ["hsl-league"]);
  assert.equal(game.localDate, "2026-11-29");
  assert.equal(game.localStartTime, "23:30");
  assert.equal(game.localEndTime, "01:00");
  assert.equal(game.endsAt.toISOString(), "2026-11-30T07:00:00.000Z");
  assert.equal(game.status, "scheduled");
  assert.equal(game.isActive, true);
  assert.equal(Object.hasOwn(game, "confirmedCrew"), false);
});

test("uses the updated venue offsets for Manitoba as well as Alberta", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  input.games[0].timezone = "America/Winnipeg";
  input.games[0].startOffsetMinutes = -300;
  input.games[0].endOffsetMinutes = -300;
  const {events: [game]} = prepareScheduleSnapshot(input, config, now);
  assert.equal(game.localDate, "2026-11-30");
  assert.equal(game.localStartTime, "00:30");
  assert.equal(game.localEndTime, "02:00");
});

test("holds incomplete, stale, future, duplicate, differently scoped, unmapped or partial responses", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const invalid = [
    (value) => { value.complete = false; },
    (value) => { delete value.readiness; },
    (value) => { value.readiness.contract = "sync_run"; },
    (value) => { value.readiness.receiptSha256 = "not-a-digest"; },
    (value) => { value.readiness.projectionSha256 = "not-a-digest"; },
    (value) => { value.readiness.expiresAt = "2026-11-29T17:59:00Z"; },
    (value) => { delete value.games[0].endOffsetMinutes; },
    (value) => { delete value.games[0].endsAt; },
    (value) => { value.games[0].startOffsetMinutes = -800; },
    (value) => { value.sourceAsOf = "2026-11-29T14:00:00Z"; },
    (value) => { value.generatedAt = "2026-11-29T19:00:00Z"; },
    (value) => { value.scope = {...value.scope, brand: "fsl"}; },
    (value) => { value.scope = {...value.scope, teamIds: [identifiers.home]}; },
    (value) => { value.games.push(value.games[0]); },
    (value) => { value.games[0].awayTeamId = identifiers.league; },
    (value) => { value.games[0].startsAt = config.scope.to; },
    (value) => { value.games[0].timezone = "Invalid/Timezone"; },
    (value) => { value.games = []; },
    (value) => { value.games = Array(refBuddyScheduleGameLimit + 1).fill(value.games[0]); },
  ];
  for (const change of invalid) {
    const payload = snapshot(config);
    change(payload);
    assert.throws(() => prepareScheduleSnapshot(payload, config, now));
  }
});

test("publishes explicit cancellations as inactive and completed results only with both scores", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  input.games[0].status = "postponed";
  const [inactive] = prepareScheduleSnapshot(input, config, now).events;
  assert.equal(inactive.status, "removed");
  assert.equal(inactive.isActive, false);
  input.games[0].status = "final";
  input.games[0].homeScore = 0;
  assert.throws(() => prepareScheduleSnapshot(input, config, now), /result is incomplete/);
  input.games[0].awayScore = 2;
  const [result] = prepareScheduleSnapshot(input, config, now).events;
  assert.equal(result.status, "final");
  assert.equal(result.firstScore, 0);
  assert.equal(result.secondScore, 2);
});

test("signs the exact read-only schedule request bytes", () => {
  const headers = signedScheduleHeaders("secret", "{}", new Date("2026-09-01T12:00:00Z"));
  assert.equal(headers["X-RefBuddy-Timestamp"], "1788264000");
  assert.equal(headers["X-RefBuddy-Signature"], "cb09a23214e084108029c36781adff9cb54741f85776995a4b4ecc4cfd79f1b2");
});

test("permits 400 uniquely identified games and holds a wider window before any write", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  assert.equal(refBuddyScheduleGameLimit, 400);
  input.games = Array.from({length: refBuddyScheduleGameLimit}, (_, index) => ({
    ...input.games[0],
    id: "00000000-0000-4000-8000-" + (index + 1).toString().padStart(12, "0"),
  }));
  assert.equal(prepareScheduleSnapshot(input, config, now).events.length, 400);
  input.games.push({...input.games[0], id: "00000000-0000-4000-8000-000000000401"});
  assert.throws(() => prepareScheduleSnapshot(input, config, now), /not qualified/);
});

test("holds a season rollover while the new window still contains active events from another season", () => {
  const staleGame = {source: "ref_buddy", sourceSeasonId: "old-season", isActive: true};
  assert.throws(() => verifyScheduleWindowEvent(staleGame, identifiers.season, false), /Another Ref Buddy season/);
  assert.doesNotThrow(() => verifyScheduleWindowEvent({...staleGame, isActive: false}, identifiers.season, false));
  assert.throws(() => verifyScheduleWindowEvent({source: "ramp", isActive: true}, identifiers.season, false), /Another schedule source/);
  const currentGame = {...staleGame, sourceSeasonId: identifiers.season};
  assert.throws(() => verifyScheduleWindowEvent(currentGame, identifiers.season, false), /omitted previously published/);
  assert.doesNotThrow(() => verifyScheduleWindowEvent(currentGame, identifiers.season, true));
});

test("uses separate attested offsets at both boundaries when an interval crosses a DST shift", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  input.games[0].startsAt = "2026-11-30T06:30:00Z";
  input.games[0].endsAt = "2026-11-30T08:00:00Z";
  input.games[0].startOffsetMinutes = -360;
  input.games[0].endOffsetMinutes = -420;
  const [game] = prepareScheduleSnapshot(input, config, now).events;
  assert.equal(game.localStartTime, "00:30");
  assert.equal(game.localEndTime, "01:00");
});
for (const [brand, firstScore, secondScore] of [["hsl", 0, 3], ["fsl", 9, 0]]) {
  test(`${brand} preserves a published final and holds unverified result changes`, () => {
    const org = organization();
    org.portalBrand = brand;
    org.refBuddyScheduleIntegration.brand = brand;
    const config = readScheduleIntegration(org, brand);
    const asEvent = (properties = {}) => {
      const payload = snapshot(config);
      Object.assign(payload.games[0], properties);
      return prepareScheduleSnapshot(payload, config, now).events[0];
    };
    const final = asEvent({status: "final", homeScore: firstScore, awayScore: secondScore});
    const stored = {
      ...final,
      startsAt: {toMillis: () => final.startsAt.getTime()},
      endsAt: {toMillis: () => final.endsAt.getTime()},
    };
    const scheduled = asEvent();
    assert.equal(preserveRefBuddyResult(scheduled, undefined).firstScore, null);
    assert.equal(preserveRefBuddyResult(scheduled, undefined).secondScore, null);
    const retained = preserveRefBuddyResult(scheduled, stored);
    assert.deepEqual(retained, final);
    assert.deepEqual(preserveRefBuddyResult(scheduled, retained), final);
    assert.deepEqual(preserveRefBuddyResult(final, retained), final);

    const cancelled = asEvent({status: "cancelled"});
    assert.equal(preserveRefBuddyResult(cancelled, scheduled).isActive, false);
    assert.throws(() => preserveRefBuddyResult(cancelled, stored), /separate score evidence/);
    assert.throws(() => preserveRefBuddyResult(
      asEvent({status: "final", homeScore: firstScore + 1, awayScore: secondScore}), stored,
    ), /separate score evidence/);
    assert.throws(() => preserveRefBuddyResult(
      asEvent({venue: "Different Arena"}), stored,
    ), /conflicting time or venue/);
    assert.throws(() => preserveRefBuddyResult(scheduled, {...stored, sourceUid: "different-game"}),
      /conflicting source identity/);
  });
}

test("publishes unrelated games while holding a disputed final, and only a matching final clears it", () => {
  const config = readScheduleIntegration(organization(), "hsl");
  const input = snapshot(config);
  const scheduled = prepareScheduleSnapshot(input, config, now).events[0];
  const final = {...scheduled, status: "final", sourceStatus: "final", firstScore: 0, secondScore: 3};
  const corrected = {...final, firstScore: 1};
  const cancelled = {...scheduled, status: "removed", sourceStatus: "cancelled", isActive: false};
  const extra = {...scheduled, id: "other-fixture"};
  const prior = new Map([[final.id, final]]);
  for (const conflict of [corrected, cancelled]) {
    const mixed = planRefBuddyPublication([conflict, extra], prior, []);
    assert.deepEqual(mixed, {publish: [extra], heldFinalIds: [final.id]});
    assert.deepEqual(planRefBuddyPublication([scheduled, extra], prior, mixed.heldFinalIds), mixed);
    assert.deepEqual(planRefBuddyPublication([final, extra], prior, mixed.heldFinalIds),
      {publish: [final, extra], heldFinalIds: []});
  }
  assert.throws(() => planRefBuddyPublication([extra, {...final, location: "Different Arena"}], prior, []),
    /conflicting time or venue/);
  assert.throws(() => planRefBuddyPublication([extra, {...final, sourceUid: "wrong-game"}], prior, []),
    /conflicting source identity/);
});

test("a proof that expires during Firestore reads only writes warning health", async (t) => {
  const {initializeApp, deleteApp} = require("firebase-admin/app");
  const app = initializeApp({projectId: "jdb-league-hub"});
  t.after(() => deleteApp(app));
  const originalEnv = process.env;
  process.env = {
    ...originalEnv,
    REF_BUDDY_PORTAL_SCHEDULE_ENABLED: "true",
    REF_BUDDY_PORTAL_SCHEDULE_SECRET: "synthetic-test-secret",
    FIRESTORE_EMULATOR_HOST: "",
  };
  t.after(() => { process.env = originalEnv; });
  t.mock.timers.enable({apis: ["Date"], now});

  const {db} = require("../lib/helpers");
  const {syncRefBuddyPortalSchedules} = require("../lib/schedule/refBuddyScheduleSync");
  const hslPath = "organizations/silent-ice-hsl";
  const organizationData = organization();
  const envelope = snapshot(readScheduleIntegration(organizationData, "hsl"));
  const eventPath = `${hslPath}/scheduleEvents/refbuddy-${identifiers.game}`;
  const query = {
    startAt: () => query,
    endBefore: () => query,
    limit: () => query,
  };
  const document = (path) => ({
    path,
    collection: (name) => collection(`${path}/${name}`),
    get: async () => ({exists: path === hslPath, data: () => organizationData}),
  });
  const collection = (path) => ({
    doc: (id) => document(`${path}/${id}`),
    orderBy: () => query,
  });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(envelope)));
  t.mock.method(db, "collection", collection);
  const writes = [];
  let readIncomingGame = false;
  t.mock.method(db, "runTransaction", async (run) => run({
    get: async () => ({size: 0, docs: []}),
    getAll: async (...refs) => refs.map(({path}) => {
      if (path === eventPath) {
        readIncomingGame = true;
        t.mock.timers.setTime(Date.parse(envelope.readiness.expiresAt));
      }
      return {exists: true, data: () => path === hslPath ? organizationData : undefined, get: () => undefined};
    }),
    set: ({path}, data) => writes.push({path, data}),
  }));

  await syncRefBuddyPortalSchedules.run({});

  assert.equal(readIncomingGame, true);
  assert.deepEqual(writes.map(({path}) => path), [`${hslPath}/scheduleSync/state`]);
  assert.equal(writes[0].data.status, "warning");
  assert.match(writes[0].data.message, /readiness expired before publication/);
});
