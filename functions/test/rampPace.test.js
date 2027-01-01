const test = require("node:test");
const assert = require("node:assert/strict");
const { JphlPace, RampPause, jphlBusy, jphlOrganization, jphlResumeTime } = require("../lib/schedule/rampPace");
const { synchronizeOrganizationSchedule } = require("../lib/schedule/rampSync");
const helpers = require("../lib/helpers");
const { FieldValue } = require("firebase-admin/firestore");

test("one clock covers discovery, primary and guest reads, with time reserved to finish", async () => {
  let time = 0;
  const pace = new JphlPace(() => time, async ms => { time += ms; });
  for (let i = 0; i < 54; i++) {
    await pace.begin();
    assert.equal(time, i * 2100);
    time += 120;
  }
  time += 3000;
  await pace.begin();
  assert.equal(time, 53 * 2100 + 3120);
  time = 420000;
  await assert.rejects(pace.begin(), RampPause);
  assert.throws(() => pace.checkTime(), RampPause);
});

test("respect provider delay and HTTP dates with a minimum hold on denial", () => {
  const now = Date.UTC(2027, 0, 1);
  const pace = new JphlPace(() => now);
  const until = now + 8 * 3600_000;
  assert.equal(jphlResumeTime(new Date(until).toUTCString(), now), until);
  assert.equal(jphlResumeTime("28800", now), until);
  for (const value of ["", null, "n/a", "0", "60"]) {
    assert.equal(jphlResumeTime(value, now), now + 1800_000);
  }
  for (const status of [429, 403, 503]) {
    const res = new Response("", { status, headers: { "Retry-After": "28800" } });
    assert.throws(() => pace.check(res), e => e instanceof RampPause && e.resumeAtMs === until);
  }
  assert.throws(() => pace.check(new Response("", { status: 429 })), RampPause);
  assert.doesNotThrow(() => pace.check(new Response("", { status: 500 })));
  assert.equal(jphlBusy({ rampLeaseUntilMs: now + 1 }, now), true);
  assert.equal(jphlBusy({ rampLeaseUntilMs: now, rampResumeAtMs: until }, now), true);
  assert.equal(jphlBusy({ rampLeaseUntilMs: now, rampResumeAtMs: until }, until), false);
  assert.equal(jphlBusy({ rampResumeAtMs: "bad value" }, now), true);
});

function fakeStore(t, state, autoDiscoverSeason) {
  const docs = rows => ({ get: async () => ({ docs: rows }) });
  const teams = ["1", "2"].map(id => ({ id, data: () => ({ sourceTeamId: id, sourceDivisionId: "123" }) }));
  const hubs = [{ id: "hub", ref: { collection: () => docs(teams) } }];
  const leagues = [{ id: "league", ref: { collection: () => docs(hubs) } }];
  const scheduleIntegration = { provider: "ramp", enabled: true, associationId: "1", seasonId: "2", autoDiscoverSeason };
  const org = {
    get: async () => ({ exists: true, data: () => ({ scheduleIntegration }) }),
    collection: name => {
      if (name === "leagues") return docs(leagues);
      if (name === "scheduleSync") return { doc: () => ({}) };
      throw new Error("No schedule reconciliation expected");
    },
  };
  t.mock.method(helpers.db, "collection", () => ({ doc: () => org }));
  t.mock.method(helpers.db, "runTransaction", async callback => callback({
    get: async () => ({ data: () => state, get: key => state[key] }),
    set: (_ref, update) => {
      for (const [key, value] of Object.entries(update)) {
        if (FieldValue.delete().isEqual(value)) delete state[key];
        else state[key] = value;
      }
    },
  }));
}

for (const discovery of [true, false]) {
  test("overlap and denial preserve last success and prevent more reads at " + (discovery ? "directory" : "feed"), async t => {
    const state = { lastSuccessAt: 123 };
    fakeStore(t, state, discovery);
    const run = () => synchronizeOrganizationSchedule(jphlOrganization);
    let reads = 0;
    const held = e => e.code === "resource-exhausted";
    const earliest = Date.now() + 8 * 3600_000;
    t.mock.method(global, "fetch", async () => {
      reads++;
      assert.ok(state.rampLeaseUntilMs > Date.now());
      await assert.rejects(run(), held);
      return new Response("", { status: 429, headers: { "Retry-After": "28800" } });
    });
    await assert.rejects(run(), held);
    assert.equal(state.status, "warning");
    assert.equal(state.removalsSkipped, true);
    assert.equal(state.rampLeaseUntilMs, undefined);
    assert.equal(state.lastSuccessAt, 123);
    assert.ok(state.rampResumeAtMs >= earliest);
    await assert.rejects(run(), held);
    assert.equal(reads, 1);
  });
}
