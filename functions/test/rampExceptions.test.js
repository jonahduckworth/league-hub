const test = require("node:test");
const assert = require("node:assert/strict");
const { unrelatedJphlCalendar } = require("../lib/schedule/rampExceptions");
const { assertEquivalent, buildPlan } = require("../scripts/plan-jphl-recovery");

const org = "JMl7VkKm9tAADBaxxdiI";
const config = {
  baseUrl: "https://juniorprospectshockeyleague.com", associationId: "2888",
  seasonId: "14553", divisionIds: { "18U": "16622" },
};
const routes = {
  398242: "EPIC Hockey Academy", 398245: "Langley HA", 398241: "Cowichan Jr Capitals", 399986: "Velocity HA",
};

for (const [id, first, second, calendar] of [
  [2017245, "Velocity HA", "Oxford Sabres", 398242],
  [2017260, "EPIC Hockey Academy", "Barrie HTI Stars", 398245],
  [2017264, "Langley HA", "Oxford Sabres", 398242],
  [2017266, "Titans Hockey Union", "EPIC Hockey Academy", 398245],
  [2076597, "Oxford Sabres", "Velocity HA", 398242],
  [2076600, "Velocity HA", "Wolves Hockey Club", 398242],
  [2013194, "Surrey Eagles Hockey Academy", "Langley HA", 398241],
  [2013158, "Cowichan Jr Capitals", "Okanagan HC", 399986],
  [2013197, "Cowichan Jr Capitals", "Coquitlam HC", 399986],
]) {
  test("only the unrelated JPHL 18U owner is excluded for " + id, () => {
    const team = {
      name: "18U AAA - " + routes[calendar], ageGroup: "18U", sourceTeamId: String(calendar), sourceDivisionId: "16622",
    };
    const event = {
      sourceUid: "leaguegame-" + id, sourceSeasonId: "14553", division: "18U AAA",
      firstTeamName: "18U AAA - " + first, secondTeamName: "18U AAA - " + second,
    };
    const blocked = (o = org, c = {}, t = {}, e = {}) =>
      unrelatedJphlCalendar(o, { ...config, ...c }, { ...team, ...t }, { ...event, ...e });
    assert.equal(blocked(), true);
    assert.equal(blocked(org, {}, {}, { sourceUid: event.sourceUid + "@rampinteractive.com" }), true);
    assert.equal(blocked("other"), false);
    for (const c of [{ seasonId: "1" }, { associationId: "1" }, { baseUrl: "https://example.test" }, { divisionIds: {} }]) {
      assert.equal(blocked(org, c), false);
    }
    for (const t of [{ sourceTeamId: "1" }, { sourceDivisionId: "1" }, { name: event.firstTeamName }, { ageGroup: "15U" }]) {
      assert.equal(blocked(org, {}, t), false);
    }
    for (const e of [{ sourceUid: "leaguegame-1" }, { sourceUid: "tournamentgame-" + id },
      { sourceSeasonId: "1" }, { division: "15U AAA" }, { firstTeamName: team.name }, { secondTeamName: team.name }]) {
      assert.equal(blocked(org, {}, {}, e), false);
    }
  });
}

test("offline plan accepts freshness timestamps only and rejects schedule or identity drift", () => {
  const base = { authority: "A", events: { item: { data: { teamIds: ["a"], firstScore: 1, sourceUid: "uid", lastSeenAt: 1 } } } };
  const fresh = structuredClone(base);
  fresh.events.item.data.lastSeenAt = 2;
  assert.doesNotThrow(() => assertEquivalent(base, fresh));
  for (const field of ["firstScore", "startsAt", "teamIds", "sourceUid", "previousSourceUids", "isActive"]) {
    const changed = structuredClone(fresh);
    changed.events.item.data[field] = "changed";
    assert.throws(() => assertEquivalent(base, changed));
  }
  assert.throws(() => assertEquivalent(base, { ...fresh, authority: "B" }));
  assert.throws(() => assertEquivalent(base, { ...fresh, events: {} }));
  assert.throws(() => buildPlan(__dirname, fresh, new Date()), /ENOENT/);
});

test("a missing route cannot be reused by an unrelated nearby fixture through a prior alias", () => {
  const { missingJphlIdentity } = require("../lib/schedule/rampExceptions");
  const { reconcileSchedule } = require("../lib/schedule/rampLogic");
  const missing = new Set(["leaguegame-2013197"]);
  const old = {
    id: "existing", sourceUid: "leaguegame-2013197@rampinteractive.com", previousSourceUids: [],
    sourceSeasonId: "14553", firstTeamName: "Cowichan", secondTeamName: "Coquitlam",
    title: "Cowichan vs Coquitlam", startsAt: new Date(0), location: "Rink",
    isActive: true, teamIds: ["A", "B"], hubIds: [], leagueIds: [],
  };
  const incoming = {
    ...old, startsAt: new Date(16 * 3600_000), title: "Cowichan vs Other",
    sourceUid: "leaguegame-999", secondTeamName: "Other", teamIds: ["A", "C"],
  };
  const reconcile = rows => reconcileSchedule(rows, [incoming], {
    sourceSeasonId: "14553", allowRemovals: false, preserveExistingScope: true,
  });
  assert.equal(reconcile([old]).counts.replaced, 1);
  for (const row of [old, { ...old, sourceUid: "another", previousSourceUids: [old.sourceUid] }]) {
    const protectedRows = [row].filter(x => !missingJphlIdentity(x, missing, new Set()));
    assert.equal(reconcile(protectedRows).counts.replaced, 0);
    assert.equal(missingJphlIdentity(row, new Set(), new Set()), false);
    assert.equal(missingJphlIdentity(row, missing, new Set([row.sourceUid])), false);
  }
  assert.equal(missingJphlIdentity(incoming, missing, new Set()), false);
});
