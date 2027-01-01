const test = require("node:test");
const assert = require("node:assert/strict");
const { guestFallbacks, guestGames, splitGuestMigrations, supplementGuests } = require("../lib/schedule/rampGuests");
const { reconcileSchedule } = require("../lib/schedule/rampLogic");

const org = "JMl7VkKm9tAADBaxxdiI";
const source = {
  baseUrl: "https://juniorprospectshockeyleague.com",
  associationId: "2888", seasonId: "14553", divisionIds: { "18U": "16622" },
};
const teams = ["18U AAA - Montreal Ravens", "Ste. Cecile Stallions",
  "18U AAA - MacLachlan College Mariners", "18U AAA - Oxford Sabres"].map((name, i) => ({
  id: "team" + i, hubId: "hub" + i, leagueId: "j", name,
  sourceDivisionId: "16622", ageGroup: "18U",
}));
const guests = guestFallbacks(org, source, teams);
const game = {
  sourceSeasonId: "14553", sourceUid: "leaguegame-100",
  firstTeamName: "18U AAA - Oxford Sabres", secondTeamName: "18U AAA - Ste. Cecile Academy",
  title: "Oxford vs Ste. Cecile", startsAt: new Date(1234), endsAt: new Date(4567),
  status: "final", firstScore: 3, secondScore: 1,
};
const events = [guests[1], guests[3]].flatMap((guest) => guestGames(guest, [game]));
const existing = {
  ...events[0], id: "retained", isActive: true, previousSourceUids: [],
};
function reconcile(rows = []) {
  return reconcileSchedule([], rows, { sourceSeasonId: "14553", allowRemovals: false });
}

test("only fills verified missing routes in the reviewed org, season and division", () => {
  assert.deepEqual(guests.map((g) => g.sourceTeamId), ["409342", "401914", "400960", "400103"]);
  for (const change of [{ seasonId: "123" }, { associationId: "99" }, { baseUrl: "other" }, { divisionIds: {} }]) {
    assert.deepEqual(guestFallbacks(org, { ...source, ...change }, teams), []);
  }
  assert.deepEqual(guestFallbacks("other", source, teams), []);
  assert.deepEqual(guestFallbacks(org, source, [teams[3], teams[3]]), []);
  assert.deepEqual(guestFallbacks(org, source, [{ ...teams[3], sourceTeamId: "5" }]), []);
  assert.deepEqual(guestFallbacks(org, source, [{ ...teams[3], ageGroup: "17U" }]), []);
  assert.deepEqual(guestFallbacks(org, source, [teams[3], { sourceTeamId: "400103" }]), []);
});

test("empty, unrelated, ambiguous or wrong-season calendar is a failed feed", () => {
  for (const rows of [[], [game, game], [{ ...game, sourceSeasonId: "14554" }],
    [{ ...game, firstTeamName: "18U AAA - Calgary Stallions" }], [{ ...game, secondTeamName: game.firstTeamName }]]) {
    assert.throws(() => guestGames(guests[3], rows));
  }
  const tournament = { ...game, sourceUid: "tournamentgame-1", firstTeamName: "18U AAA: 18U AAA - MacLachlan College" };
  const placeholder = { ...tournament, firstTeamName: "18U AAA: 18U AAA - 4", secondTeamName: "18U AAA - 13" };
  assert.throws(() => guestGames(guests[2], [placeholder]));
  assert.equal(guestGames(guests[2], [placeholder, tournament]).length, 1);
});

test("a guest pair adds one stable fixture and preserves both sides on replay", () => {
  const plan = reconcile();
  assert.equal(supplementGuests(plan, [], events), 0);
  assert.equal(plan.upserts.length, 1);
  const [row] = plan.upserts;
  assert.equal(row.guestOnly, true);
  assert.equal(row.event.firstTeamId, teams[3].id);
  assert.equal(row.event.secondTeamId, teams[1].id);
  const next = reconcile();
  assert.equal(supplementGuests(next, [{ ...existing, ...row.event, id: row.id, guestOnly: true }], events), 0);
  assert.equal(next.upserts[0].id, row.id);
  assert.deepEqual(next.counts, { added: 0, updated: 1, replaced: 0, removed: 0 });
});

test("merging a primary observation adds scope only and rejects divergent scores", () => {
  const plan = reconcile([events[0]]);
  assert.equal(supplementGuests(plan, [], [events[1]]), 0);
  assert.deepEqual(plan.upserts[0].event.teamIds, ["team1", "team3"]);
  assert.equal(supplementGuests(plan, [], [{ ...events[1], firstScore: 7 }]), 1);
  assert.equal(plan.upserts[0].event.firstScore, 3);
  assert.equal(plan.upserts.length, 1);
});

test("prior aliases, reused IDs, disabled rows and historical conflicts stay held", () => {
  for (const rows of [
    [existing, { ...existing, sourceUid: game.sourceUid + "@rampinteractive.com" }],
    [{ ...existing, sourceUid: "other", previousSourceUids: [game.sourceUid] }],
    [{ ...existing, isActive: false }],
    [{ ...existing, firstScore: 10 }],
    [{ ...existing, firstTeamId: "old" }],
    [{ ...existing, secondTeamId: "old" }],
    [{ ...existing, firstTeamName: "changed" }],
  ]) {
    const plan = reconcile();
    assert.equal(supplementGuests(plan, rows, events), 1);
    assert.deepEqual(plan.upserts, []);
    assert.deepEqual(plan.removals, []);
  }
});

test("incoming primary aliases cannot duplicate guest records or displace their final scores", () => {
  const prior = [{ ...existing, guestOnly: true }];
  for (const suffix of ["", "@rampinteractive.com"]) {
    const observation = { ...events[0], sourceUid: game.sourceUid + suffix };
    const { primary, migrations } = splitGuestMigrations(prior, [observation], game.sourceSeasonId);
    assert.deepEqual(primary, []);
    const plan = reconcile(primary);
    assert.equal(supplementGuests(plan, prior, [{ ...migrations[0], secondScore: 7 }]), 1);
    assert.deepEqual(plan.upserts, []);
    assert.equal(supplementGuests(plan, prior, migrations), 0);
    assert.equal(plan.upserts.length, 1);
    assert.equal(plan.upserts[0].id, "retained");
    assert.equal(plan.upserts[0].event.sourceUid, game.sourceUid);
  }
});
