/**
 * Offline-only plan for the JPHL 2026/27 calendar transition. No credentials,
 * network or writes. The protected evidence folder stays outside the repo.
 * Run after npm run build with node scripts/plan-jphl-recovery.js <folder>.
 */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { guestFallbacks, guestGames, supplementGuests } = require("../lib/schedule/rampGuests");
const { parseRampCalendar, reconcileSchedule } = require("../lib/schedule/rampLogic");
const { unrelatedJphlCalendar } = require("../lib/schedule/rampExceptions");
const { jphlOrganization } = require("../lib/schedule/rampPace");

const source = {
  baseUrl: "https://juniorprospectshockeyleague.com", associationId: "2888",
  seasonId: "14553", divisionIds: { "18U": "16622" },
};
const evidence = {
  "protected-paced.json": "92c0e196dafa4ebcf8a18cb0a6e020c295334ab8a3faec81caf58c3bd1d06f08",
  "teams.json": "65b5250172c34d59176108063a9b6f57bad0304ed8a2a96c02a9eaf06b0ea806",
  "400103.ics": "14b621a92e498959ab4bc3691db4b89075cbf3ba90687149a1803cc8701c1519",
  "401914.ics": "e398573e439933c3775e635f32c37b15b96abf7a05d3b0d04b9ef2438738522a",
  "409342.ics": "e9c357ec58a3a18caf770a6d8405bbb68c77048990961099e2b6d243b2b08749",
  "division.ics": "1556a0a33a432207f61f2cf0cf71972ef295f823c39c265877e3f8b675b0b5b2",
  "mac.ics": "be6126c06bbdd1ad97d156f97759b840bc41ba358ed988df6c0b232bb8bd31e3",
};
const restored = ["2017240", "2017242", "2076598"];
const corrected = ["2017265", "2019333", "2076596"];
const duplicates = "2017259";
const stamp = d => ({ _sec: Math.floor(d.getTime() / 1000), _nsec: d.getMilliseconds() * 1000000 });
const digest = x => crypto.createHash("sha256").update(x).digest("hex");
const unique = values => [...new Set(values)];
const canonical = uid => uid.replace(/@rampinteractive\.com$/, "");

function readEvidence(dir) {
  const files = {};
  for (const [name, expected] of Object.entries(evidence)) {
    const bytes = fs.readFileSync(path.join(dir, name));
    assert.equal(digest(bytes), expected, "Evidence digest mismatch for " + name);
    files[name] = bytes.toString();
  }
  const teams = JSON.parse(files["teams.json"]).map(t => ({
    ...t, hubId: t.hub, leagueId: t.league, sourceDivisionId: t.sourceDivisionId || "16622",
  }));
  const guests = guestFallbacks(jphlOrganization, source, teams);
  assert.equal(guests.length, 4);
  const parse = name => parseRampCalendar(files[name], "America/Edmonton")
    .map(e => ({ ...e, sourceSeasonId: source.seasonId }));
  const calendars = guests.flatMap(team =>
    guestGames(team, parse((team.sourceTeamId === "400960" ? "mac" : team.sourceTeamId) + ".ics")));
  const division = parse("division.ics");
  return { base: JSON.parse(files["protected-paced.json"]), teams, division, calendars };
}

function one(rows) {
  assert.equal(rows.length, 1, "Ambiguous or missing record");
  return rows[0];
}

function verifyFixture(a, b) {
  for (const key of ["sourceUid", "firstTeamName", "secondTeamName", "status", "location", "division"]) {
    assert.equal(a[key], b[key], key + " differs from the division calendar");
  }
  for (const key of ["firstScore", "secondScore"]) assert.equal(a[key] ?? null, b[key] ?? null);
  for (const key of ["startsAt", "endsAt"]) {
    assert.deepEqual(a[key] instanceof Date ? stamp(a[key]) : a[key], stamp(b[key]));
  }
}

function verifiedGuest(id, division, calendars) {
  const uid = "leaguegame-" + id;
  const fixture = one(division.filter(g => g.sourceUid === uid));
  const feeds = calendars.filter(g => g.sourceUid === uid);
  assert(feeds.length > 0 && fixture.status === "final");
  for (const game of feeds) verifyFixture(game, fixture);
  const plan = reconcileSchedule([], [], { sourceSeasonId: "14553", allowRemovals: false });
  assert.equal(supplementGuests(plan, [], feeds), 0);
  return one(plan.upserts);
}

function localTime(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Edmonton", hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date).map(p => [p.type, p.value]));
  return { date: [parts.year, parts.month, parts.day].join("-"), time: parts.hour + ":" + parts.minute };
}

function finalRecord(event, prior, at) {
  const start = localTime(event.startsAt);
  assert.equal(event.timezone, "America/Edmonton");
  assert.equal(event.status, "final");
  return {
    ...prior, ...event, source: "ramp", sourceUid: prior?.sourceUid ?? event.sourceUid,
    previousSourceUids: prior?.previousSourceUids ?? [], guestOnly: true, isActive: true,
    firstTeamId: event.firstTeamId ?? null, secondTeamId: event.secondTeamId ?? null,
    startsAt: stamp(event.startsAt), endsAt: stamp(event.endsAt),
    sourceUpdatedAt: event.sourceUpdatedAt ? stamp(event.sourceUpdatedAt) : null,
    localDate: start.date, localStartTime: start.time, localEndTime: localTime(event.endsAt).time,
    createdAt: prior?.createdAt ?? at, lastSeenAt: at, sourceMissingSince: null,
  };
}

function scopeFor(teams) {
  return {
    teamIds: teams.map(t => t.id), hubIds: unique(teams.map(t => t.hubId)),
    leagueIds: unique(teams.map(t => t.leagueId)),
  };
}

function assertEquivalent(base, current) {
  const comparable = row => Object.fromEntries(Object.entries(row)
    .filter(([key]) => !["sourceUpdatedAt", "lastSeenAt", "updatedAt"].includes(key)));
  assert.equal(current.authority, base.authority);
  assert.deepEqual(Object.keys(current.events).sort(), Object.keys(base.events).sort());
  for (const [id, original] of Object.entries(base.events)) {
    assert.deepEqual(comparable(original.data), comparable(current.events[id].data), "Unexpected schedule drift " + id);
  }
}

// The baseline determines the keep set. A fresh post-refresh backup supplies
// actual timestamps and versions, never the authority to expand the plan.
function buildPlan(dir, current, now) {
  const { base, teams, division, calendars } = readEvidence(dir);
  assertEquivalent(base, current);
  const at = stamp(now);
  const team = id => one(teams.filter(t => t.id === id));
  const fixture = uid => one(division.filter(g => g.sourceUid === uid));
  const ids = Object.keys(base.events).filter(id => base.events[id].data.isActive);
  const refreshed = ids.filter(id => base.events[id].data.lastSeenAt._sec >= base.sync.data.lastAttemptAt._sec);
  assert.equal(refreshed.length, 868);
  const prior = id => current.events[id].data;
  const writes = new Map();
  const changes = {};
  const keep = new Set();
  const edit = (id, reason, data) => {
    if (!writes.has(id)) {
      const old = current.events[id];
      assert(!old?.data.jphlRepair);
      writes.set(id, { id, before: old ?? null, reasons: [], after: {} });
    }
    const write = writes.get(id);
    assert(!write.reasons.includes(reason));
    write.reasons.push(reason);
    changes[reason] = (changes[reason] || 0) + 1;
    write.after = {
      ...write.after, ...data, updatedAt: at,
      jphlRepair: { id: "jphl-14553-20270102", at, reasons: [...write.reasons] },
    };
  };

  for (const id of ids.filter(k => !refreshed.includes(k))) {
    const row = prior(id);
    const matches = refreshed.filter(k => canonical(row.sourceUid) === prior(k).sourceUid);
    if (!matches.length) continue;
    const match = one(matches);
    const live = prior(match);
    assert.equal(row.sourceUid, live.sourceUid + "@rampinteractive.com");
    for (const key of ["sourceSeasonId", "sourceGameId", "firstTeamName", "secondTeamName",
      "division", "firstTeamId", "secondTeamId"]) assert.equal(row[key], live[key]);
    if (row.sourceGameId !== duplicates) {
      for (const key of ["teamIds", "hubIds", "leagueIds"]) {
        assert.deepEqual([...row[key]].sort(), [...live[key]].sort());
      }
    }
    if (row.status === "final") {
      if (row.sourceGameId === "2013223") verifyFixture(live, fixture(live.sourceUid));
      else assert.deepEqual([live.firstScore, live.secondScore], [row.firstScore, row.secondScore]);
    }
    keep.add(match);
    // Keep all original fixture fields, scores and UIDs. Exclude the archived
    // document from source=ramp queries, including inactive alias matching.
    edit(id, "archive", { ...row, source: "ramp-archive", isActive: false, archivedFor: match });
  }
  assert.equal(keep.size, 101);

  for (const id of [...restored, ...corrected, duplicates]) {
    const guest = verifiedGuest(id, division, calendars);
    const uid = guest.event.sourceUid;
    if (restored.includes(id)) {
      const owner = one(refreshed.filter(k => prior(k).previousSourceUids.some(u => canonical(u) === uid)));
      const row = prior(owner);
      verifyFixture(row, fixture(row.sourceUid));
      assert(row.sourceUid !== uid && !current.events[guest.id]);
      const aliases = row.previousSourceUids.filter(u => canonical(u) === uid);
      edit(owner, "retireAlias", {
        ...row, previousSourceUids: row.previousSourceUids.filter(u => !aliases.includes(u)),
        archivedSourceUids: aliases,
      });
      edit(guest.id, "insertFinal", finalRecord(guest.event, null, at));
    } else if (corrected.includes(id)) {
      const target = one(ids.filter(k => canonical(prior(k).sourceUid) === uid));
      const row = prior(target);
      assert.equal(row.status, "scheduled");
      assert(!refreshed.includes(target));
      edit(target, "correctFinal", finalRecord(guest.event, row, at));
    } else {
      const target = one(refreshed.filter(k => prior(k).sourceUid === uid));
      const row = prior(target);
      verifyFixture(row, fixture(uid));
      const oxford = team(guest.event.firstTeamId);
      assert.equal(oxford.name, "18U AAA - Oxford Sabres");
      assert.equal(team(row.secondTeamId).name, "18U AAA - Titans Hockey Union");
      edit(target, "restoreOxford", {
        ...row, firstTeamId: oxford.id, ...scopeFor([team(row.secondTeamId), oxford]),
      });
    }
  }

  for (const id of refreshed) {
    const row = writes.get(id)?.after ?? prior(id);
    const linked = row.teamIds.map(team);
    const unrelated = linked.filter(t => unrelatedJphlCalendar(jphlOrganization, source, t, row));
    if (!unrelated.length) continue;
    const extra = one(unrelated);
    verifyFixture(row, fixture(row.sourceUid));
    assert(extra.id !== row.firstTeamId && extra.id !== row.secondTeamId);
    const remaining = linked.filter(t => t !== extra);
    assert(remaining.length > 0 && remaining.every(t => [row.firstTeamId, row.secondTeamId].includes(t.id)));
    edit(id, "excludeUnrelated", { ...row, ...scopeFor(remaining) });
  }
  assert.deepEqual(changes, {
    archive: 101, retireAlias: 3, insertFinal: 3, correctFinal: 3, restoreOxford: 1, excludeUnrelated: 9,
  });
  assert.equal(writes.size, 119);
  const active = [...ids.filter(id => !writes.has(id)).map(prior),
    ...[...writes.values()].map(w => w.after).filter(e => e.isActive)];
  assert.equal(active.length, 879);
  assert.equal(unique(active.map(e => canonical(e.sourceUid))).length, active.length);
  return { changes, writes: [...writes.values()], keep: [...keep] };
}

module.exports = { readEvidence, buildPlan, assertEquivalent, verifyFixture };
if (require.main === module) {
  const directory = process.argv[2];
  const { base } = readEvidence(directory);
  const plan = buildPlan(directory, base, new Date());
  console.log("Offline rehearsal only", plan.changes, plan.writes.length, "documents");
}
