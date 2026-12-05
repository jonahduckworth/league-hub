const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} = require("@firebase/rules-unit-testing");
const {
  doc,
  getDoc,
  getDocs,
  collection,
  Timestamp,
  query,
  where,
  setDoc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} = require("firebase/firestore");
const {
  ref,
  uploadBytes,
} = require("firebase/storage");

// Storage rules read Firestore documents through the emulator's configured
// project, so the test SDK must use the same demo project as firebase.rules-test.json.
const projectId = "demo-league-hub-rules";
let testEnv;

function emulatorAddress(name, fallbackPort) {
  const value = process.env[name] ?? `127.0.0.1:${fallbackPort}`;
  const [host, port] = value.split(":");
  return { host, port: Number(port) };
}

function user(overrides = {}) {
  return {
    id: "user",
    email: "user@example.com",
    displayName: "User",
    role: "staff",
    orgId: "org-1",
    leagueIds: [],
    hubIds: [],
    teamIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    isActive: true,
    hasAcceptedCommunityGuidelines: true,
    ...overrides,
  };
}

async function seedFirestore(entries) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all(entries.map(([documentPath, data]) =>
      setDoc(doc(db, documentPath), data)));
  });
}

before(async () => {
  const root = path.resolve(__dirname, "../..");
  const firestore = emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080);
  const storage = emulatorAddress("FIREBASE_STORAGE_EMULATOR_HOST", 9199);
  testEnv = await initializeTestEnvironment({
    projectId,
    firestore: {
      ...firestore,
      rules: fs.readFileSync(path.join(root, "firestore.rules"), "utf8"),
    },
    storage: {
      ...storage,
      rules: fs.readFileSync(path.join(root, "storage.rules"), "utf8"),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.clearStorage();
});

after(async () => {
  await testEnv.cleanup();
});

test("invitation acceptance rejects forged league assignments", async () => {
  const expiresAt = Timestamp.fromMillis(Date.now() + 60 * 60 * 1000);
  const invite = {
    orgId: "org-1",
    email: "invitee@example.com",
    role: "staff",
    leagueIds: ["league-1"],
    hubIds: ["hub-1"],
    teamIds: ["team-1"],
    invitedBy: "admin",
    invitedByName: "Admin",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt,
    status: "pending",
    token: "token",
  };
  await seedFirestore([
    ["organizations/org-1/invitations/invite-1", invite],
  ]);

  const context = testEnv.authenticatedContext("invitee", {
    email: "invitee@example.com",
  });
  const requestedUser = user({
    id: "invitee",
    email: "invitee@example.com",
    acceptedInvitationId: "invite-1",
    leagueIds: ["league-1", "forged-league"],
    hubIds: ["hub-1"],
    teamIds: ["team-1"],
  });

  await assertFails(setDoc(doc(context.firestore(), "users/invitee"), requestedUser));
  await assertSucceeds(setDoc(
    doc(context.firestore(), "users/invitee"),
    { ...requestedUser, leagueIds: ["league-1"] },
  ));
});

test("expired and legacy pending invitations cannot be read or redeemed", async () => {
  const expiredInvite = {
    orgId: "org-1",
    email: "invitee@example.com",
    role: "staff",
    leagueIds: [],
    hubIds: [],
    teamIds: [],
    invitedBy: "admin",
    invitedByName: "Admin",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: Timestamp.fromMillis(Date.now() - 60 * 1000),
    status: "pending",
    token: "expired-token",
  };
  const legacyInvite = {
    ...expiredInvite,
    email: "legacy@example.com",
    token: "legacy-token",
  };
  delete legacyInvite.expiresAt;
  await seedFirestore([
    ["organizations/org-1/invitations/expired", expiredInvite],
    ["organizations/org-1/invitations/legacy", legacyInvite],
    ["invitationLookups/expired-token", {
      token: "expired-token",
      orgId: "org-1",
      invitationId: "expired",
      email: "invitee@example.com",
      status: "pending",
      expiresAt: expiredInvite.expiresAt,
    }],
    ["invitationLookups/legacy-token", {
      token: "legacy-token",
      orgId: "org-1",
      invitationId: "legacy",
      email: "legacy@example.com",
      status: "pending",
    }],
  ]);

  const anonymousDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonymousDb, "invitationLookups/expired-token")));
  await assertFails(getDoc(doc(anonymousDb, "invitationLookups/legacy-token")));
  await assertFails(getDoc(doc(
    anonymousDb,
    "organizations/org-1/invitations/expired",
  )));

  const expiredDb = testEnv.authenticatedContext("expired-user", {
    email: "invitee@example.com",
  }).firestore();
  await assertFails(setDoc(doc(expiredDb, "users/expired-user"), user({
    id: "expired-user",
    email: "invitee@example.com",
    acceptedInvitationId: "expired",
  })));

  const legacyDb = testEnv.authenticatedContext("legacy-user", {
    email: "legacy@example.com",
  }).firestore();
  await assertFails(setDoc(doc(legacyDb, "users/legacy-user"), user({
    id: "legacy-user",
    email: "legacy@example.com",
    acceptedInvitationId: "legacy",
  })));
});

test("current mobile clients may create invites for server expiry stamping", async () => {
  await seedFirestore([
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
    })],
  ]);
  const db = testEnv.authenticatedContext("manager").firestore();
  const invitation = {
    orgId: "org-1",
    email: "invitee@example.com",
    role: "staff",
    leagueIds: ["league-1"],
    hubIds: ["hub-1"],
    teamIds: [],
    invitedBy: "manager",
    invitedByName: "Manager",
    createdAt: "2026-08-12T00:00:00.000Z",
    status: "pending",
    token: "mobile-token",
  };
  const batch = writeBatch(db);
  batch.set(
    doc(db, "organizations/org-1/invitations/mobile-invite"),
    invitation,
  );
  batch.set(doc(db, "invitationLookups/mobile-token"), {
    token: "mobile-token",
    orgId: "org-1",
    invitationId: "mobile-invite",
    email: "invitee@example.com",
    status: "pending",
    createdAt: invitation.createdAt,
  });
  await assertSucceeds(batch.commit());

  await assertFails(setDoc(
    doc(db, "organizations/org-1/invitations/too-long"),
    {
      ...invitation,
      token: "too-long-token",
      expiresAt: Timestamp.fromMillis(Date.now() + 8 * 24 * 60 * 60 * 1000),
    },
  ));
});

test("admin cannot move a managed user into another organization", async () => {
  await seedFirestore([
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
    ["users/staff", user({ id: "staff" })],
  ]);
  const db = testEnv.authenticatedContext("admin").firestore();
  await assertFails(updateDoc(doc(db, "users/staff"), { orgId: "org-2" }));
  await assertSucceeds(updateDoc(doc(db, "users/staff"), { title: "Coach" }));
});

test("admins can update peer admin assignments but not role, status, or profile", async () => {
  await seedFirestore([
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
    ["users/peer", user({ id: "peer", role: "superAdmin" })],
    ["users/owner", user({ id: "owner", role: "platformOwner" })],
  ]);
  const db = testEnv.authenticatedContext("admin").firestore();
  await assertSucceeds(updateDoc(doc(db, "users/peer"), {
    leagueIds: ["league-1"],
    hubIds: ["hub-1"],
    teamIds: ["team-1"],
  }));
  await assertFails(updateDoc(doc(db, "users/peer"), { role: "managerAdmin" }));
  await assertFails(updateDoc(doc(db, "users/peer"), { isActive: false }));
  await assertFails(updateDoc(doc(db, "users/peer"), { title: "Commissioner" }));
  await assertFails(updateDoc(doc(db, "users/owner"), {
    leagueIds: ["league-1"],
    hubIds: ["hub-1"],
    teamIds: ["team-1"],
  }));
});

test("admin cannot replace organization owner and bootstrap a platform owner", async () => {
  const organization = {
    id: "org-1",
    name: "League Hub",
    ownerId: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  await seedFirestore([
    ["organizations/org-1", organization],
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
  ]);
  const adminDb = testEnv.authenticatedContext("admin").firestore();
  await assertFails(updateDoc(doc(adminDb, "organizations/org-1"), {
    ownerId: "attacker",
  }));

  const attackerDb = testEnv.authenticatedContext("attacker", {
    email: "attacker@example.com",
  }).firestore();
  await assertFails(setDoc(doc(attackerDb, "users/attacker"), user({
    id: "attacker",
    email: "attacker@example.com",
    role: "platformOwner",
  })));
});

test("organization creation is reserved for active platform owners", async () => {
  await seedFirestore([
    ["users/platform", user({ id: "platform", role: "platformOwner" })],
    ["users/inactive", user({ id: "inactive", role: "platformOwner", isActive: false })],
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
    ["users/manager", user({ id: "manager", role: "managerAdmin" })],
    ["users/staff", user({ id: "staff" })],
  ]);
  for (const uid of ["new-user", "inactive", "admin", "manager", "staff", "platform"]) {
    const db = testEnv.authenticatedContext(uid).firestore();
    const id = `organization-${uid}`;
    const create = setDoc(doc(db, `organizations/${id}`), { id, ownerId: uid, name: "League" });
    if (uid === "platform") {
      await assertSucceeds(create);
    } else {
      await assertFails(create);
    }
  }
});

test("portal organizations and integration configuration are server-provisioned", async () => {
  await seedFirestore([
    ["users/platform", user({ id: "platform", role: "platformOwner" })],
  ]);
  const db = testEnv.authenticatedContext("platform").firestore();
  await assertFails(setDoc(doc(db, "organizations/silent-ice-hsl"), {
    id: "silent-ice-hsl", ownerId: "platform", name: "League",
  }));
  await assertFails(setDoc(doc(db, "organizations/unreserved"), {
    id: "unreserved", ownerId: "platform", portalBrand: "hsl", name: "League",
  }));
  await assertFails(setDoc(doc(db, "organizations/unreserved"), {
    id: "unreserved", ownerId: "platform", refBuddyScheduleIntegration: {}, name: "League",
  }));
});

test("a server-created organization does not grant a client the platform owner role", async () => {
  await seedFirestore([
    ["organizations/org-1", { id: "org-1", ownerId: "incoming-owner", name: "League" }],
  ]);
  const db = testEnv.authenticatedContext("incoming-owner", { email: "incoming@example.com" }).firestore();
  await assertFails(setDoc(doc(db, "users/incoming-owner"), user({
    id: "incoming-owner",
    role: "platformOwner",
    email: "incoming@example.com",
  })));
  await assertFails(getDoc(doc(db, "organizations/org-1")));
});

test("current and new league members can read only their own schedule", async () => {
  const organizations = ["legacy-league", "silent-ice-hsl", "silent-ice-fsl"];
  await seedFirestore(organizations.flatMap((orgId, index) => [
    [`users/member-${index}`, user({ id: `member-${index}`, orgId })],
    [`organizations/${orgId}/scheduleEvents/game`, { source: "fixture", isActive: true }],
  ]));
  for (const [index, orgId] of organizations.entries()) {
    const db = testEnv.authenticatedContext(`member-${index}`).firestore();
    for (const target of organizations) {
      const read = getDoc(doc(db, `organizations/${target}/scheduleEvents/game`));
      if (target === orgId) {
        await assertSucceeds(read);
      } else {
        await assertFails(read);
      }
    }
  }
});

test("manager cannot change the roster of an unassigned team", async () => {
  await seedFirestore([
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
    })],
    ["organizations/org-1/leagues/league-1/hubs/hub-1/teams/team-1", {
      id: "team-1",
      orgId: "org-1",
      leagueId: "league-1",
      hubId: "hub-1",
      name: "Team",
      memberIds: [],
    }],
  ]);
  const db = testEnv.authenticatedContext("manager").firestore();
  const teamRef = doc(db,
    "organizations/org-1/leagues/league-1/hubs/hub-1/teams/team-1");
  await assertFails(updateDoc(teamRef, { memberIds: ["staff"] }));
  await assertSucceeds(updateDoc(teamRef, { name: "Renamed Team" }));
});

test("manager can atomically add Staff to a team in another assigned hub", async () => {
  await seedFirestore([
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1", "hub-2"],
      teamIds: ["team-2"],
    })],
    ["users/staff", user({
      id: "staff",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
    })],
    ["organizations/org-1/leagues/league-1/hubs/hub-2/teams/team-2", {
      id: "team-2",
      orgId: "org-1",
      leagueId: "league-1",
      hubId: "hub-2",
      name: "Team 2",
      memberIds: [],
    }],
  ]);
  const db = testEnv.authenticatedContext("manager").firestore();
  const batch = writeBatch(db);
  batch.update(
    doc(db, "organizations/org-1/leagues/league-1/hubs/hub-2/teams/team-2"),
    { memberIds: ["staff"] },
  );
  batch.update(doc(db, "users/staff"), {
    leagueIds: ["league-1"],
    hubIds: ["hub-1", "hub-2"],
    teamIds: ["team-2"],
  });

  await assertSucceeds(batch.commit());
});

test("manager cannot pin an announcement through a direct update", async () => {
  await seedFirestore([
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
    })],
    ["organizations/org-1/leagues/league-1", {
      id: "league-1",
      orgId: "org-1",
      name: "League",
    }],
    ["organizations/org-1/announcements/announcement-1", {
      id: "announcement-1",
      orgId: "org-1",
      scope: "league",
      leagueId: "league-1",
      hubId: null,
      teamId: null,
      title: "Update",
      body: "Body",
      authorId: "manager",
      authorName: "Manager",
      authorRole: "Manager",
      attachments: [],
      isPinned: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    }],
  ]);
  const db = testEnv.authenticatedContext("manager").firestore();
  const announcementRef = doc(db,
    "organizations/org-1/announcements/announcement-1");
  await assertFails(updateDoc(announcementRef, { isPinned: true }));
  await assertSucceeds(updateDoc(announcementRef, { title: "Edited" }));
});

test("announcement read receipts are self-written and owner-readable", async () => {
  const announcement = {
    id: "announcement-1",
    orgId: "org-1",
    scope: "league",
    leagueId: "league-1",
    hubId: null,
    teamId: null,
    title: "Update",
    body: "Body",
    authorId: "manager",
    authorName: "Manager",
    authorRole: "Manager",
    attachments: [],
    isPinned: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  await seedFirestore([
    ["users/staff", user({
      id: "staff",
      leagueIds: ["league-1"],
    })],
    ["users/other", user({id: "other"})],
    ["users/manager", user({id: "manager", role: "managerAdmin"})],
    ["users/owner", user({id: "owner", role: "superAdmin"})],
    ["organizations/org-1/announcements/announcement-1", announcement],
  ]);

  const staffDb = testEnv.authenticatedContext("staff").firestore();
  const ownReceipt = doc(staffDb,
    "organizations/org-1/announcements/announcement-1/announcementReads/staff");
  await assertSucceeds(setDoc(ownReceipt, {
    userId: "staff",
    orgId: "org-1",
    announcementId: "announcement-1",
    readAt: serverTimestamp(),
  }));
  await assertFails(setDoc(doc(staffDb,
    "organizations/org-1/announcements/announcement-1/announcementReads/other"), {
    userId: "other",
    orgId: "org-1",
    announcementId: "announcement-1",
    readAt: serverTimestamp(),
  }));
  await assertFails(setDoc(ownReceipt, {
    userId: "staff",
    orgId: "org-1",
    announcementId: "announcement-1",
    readAt: serverTimestamp(),
    displayName: "Spoofed Name",
  }));
  const otherDb = testEnv.authenticatedContext("other").firestore();
  await assertFails(setDoc(doc(otherDb,
    "organizations/org-1/announcements/announcement-1/announcementReads/other"), {
    userId: "other",
    orgId: "org-1",
    announcementId: "announcement-1",
    readAt: serverTimestamp(),
  }));
  await assertSucceeds(getDoc(ownReceipt));
  await assertFails(getDoc(doc(staffDb,
    "organizations/org-1/announcements/announcement-1/announcementReads/other")));

  const readsPath = "organizations/org-1/announcements/announcement-1/announcementReads";
  const managerDb = testEnv.authenticatedContext("manager").firestore();
  await assertFails(getDocs(collection(managerDb, readsPath)));
  const ownerDb = testEnv.authenticatedContext("owner").firestore();
  await assertSucceeds(getDocs(collection(ownerDb, readsPath)));
});

test("manager cannot overwrite another manager's out-of-scope policy file", async () => {
  await seedFirestore([
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
    })],
    ["organizations/org-1/policies/policy-1", {
      id: "policy-1",
      orgId: "org-1",
      leagueId: "league-1",
      hubId: "hub-2",
      teamId: null,
      uploadedBy: "other-manager",
      category: "Policy",
    }],
  ]);
  const objectPath = "organizations/org-1/policies/policy-1/policy.pdf";
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await uploadBytes(ref(context.storage(), objectPath), new Uint8Array([1]));
  });

  const storage = testEnv.authenticatedContext("manager").storage();
  await assertFails(uploadBytes(ref(storage, objectPath), new Uint8Array([2])));
});

test("admin policy upload requires a reserved policy document", async () => {
  await seedFirestore([
    ["users/admin", user({id: "admin", role: "superAdmin"})],
    ["organizations/org-1/policies/reserved-policy", {
      id: "reserved-policy",
      orgId: "org-1",
      leagueId: null,
      hubId: null,
      teamId: null,
      uploadedBy: "admin",
      uploadedByName: "Admin",
      category: "Policy",
      fileUrl: "",
      fileType: "application/pdf",
      fileSize: 3,
      uploadStatus: "uploading",
      versions: [],
    }],
  ]);
  const storage = testEnv.authenticatedContext("admin").storage();

  await assertSucceeds(uploadBytes(
    ref(storage, "organizations/org-1/policies/reserved-policy/policy.pdf"),
    new Uint8Array([1, 2, 3]),
  ));
  await assertFails(uploadBytes(
    ref(storage, "organizations/org-1/policies/missing-policy/policy.pdf"),
    new Uint8Array([1, 2, 3]),
  ));
});

test("policy writes allow organization, hub, and team targets but reject league-only scope", async () => {
  await seedFirestore([
    ["users/owner", user({id: "owner", role: "platformOwner", orgId: null})],
    ["users/admin", user({id: "admin", role: "superAdmin"})],
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
      teamIds: ["team-1"],
    })],
    ["users/staff", user({id: "staff"})],
    ["organizations/org-1/leagues/league-1", {
      id: "league-1",
      orgId: "org-1",
      name: "League",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-1", {
      id: "hub-1",
      orgId: "org-1",
      leagueId: "league-1",
      name: "Hub",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-1/teams/team-1", {
      id: "team-1",
      orgId: "org-1",
      leagueId: "league-1",
      hubId: "hub-1",
      name: "Team",
    }],
  ]);
  const policy = (id, uploadedBy, target) => ({
    id,
    orgId: "org-1",
    name: id,
    category: "Policy",
    uploadedBy,
    uploadedByName: uploadedBy,
    fileUrl: "",
    fileType: "pdf",
    fileSize: 10,
    versions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...target,
  });
  const adminDb = testEnv.authenticatedContext("admin").firestore();
  const ownerDb = testEnv.authenticatedContext("owner").firestore();
  const managerDb = testEnv.authenticatedContext("manager").firestore();
  const staffDb = testEnv.authenticatedContext("staff").firestore();

  await assertSucceeds(setDoc(
    doc(adminDb, "organizations/org-1/policies/org-wide"),
    policy("org-wide", "admin", {leagueId: null, hubId: null, teamId: null}),
  ));
  await assertSucceeds(setDoc(
    doc(adminDb, "organizations/org-1/policies/waiver"),
    {
      ...policy("waiver", "admin", {leagueId: null, hubId: null, teamId: null}),
      category: "Waiver",
    },
  ));
  await assertSucceeds(setDoc(
    doc(ownerDb, "organizations/org-1/policies/owner-org-wide"),
    policy("owner-org-wide", "owner", {leagueId: null, hubId: null, teamId: null}),
  ));
  await assertFails(setDoc(
    doc(ownerDb, "organizations/org-1/policies/owner-league-only"),
    policy("owner-league-only", "owner", {leagueId: "league-1", hubId: null, teamId: null}),
  ));
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/policies/manager-org-wide"),
    policy("manager-org-wide", "manager", {leagueId: null, hubId: null, teamId: null}),
  ));
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/policies/league-only"),
    policy("league-only", "manager", {leagueId: "league-1", hubId: null, teamId: null}),
  ));
  await assertSucceeds(setDoc(
    doc(managerDb, "organizations/org-1/policies/hub"),
    policy("hub", "manager", {leagueId: "league-1", hubId: "hub-1", teamId: null}),
  ));
  await assertSucceeds(setDoc(
    doc(managerDb, "organizations/org-1/policies/team"),
    policy("team", "manager", {leagueId: "league-1", hubId: "hub-1", teamId: "team-1"}),
  ));
  await assertSucceeds(updateDoc(
    doc(ownerDb, "organizations/org-1/policies/owner-org-wide"),
    {category: "Waiver"},
  ));
  await assertSucceeds(updateDoc(
    doc(adminDb, "organizations/org-1/policies/org-wide"),
    {category: "Waiver"},
  ));
  await assertSucceeds(updateDoc(
    doc(managerDb, "organizations/org-1/policies/hub"),
    {category: "Waiver"},
  ));
  await assertSucceeds(updateDoc(
    doc(managerDb, "organizations/org-1/policies/hub"),
    {teamId: "team-1"},
  ));
  await assertFails(updateDoc(
    doc(staffDb, "organizations/org-1/policies/org-wide"),
    {category: "Waiver"},
  ));
  await assertFails(setDoc(
    doc(staffDb, "organizations/org-1/policies/staff-policy"),
    policy("staff-policy", "staff", {leagueId: null, hubId: null, teamId: null}),
  ));
});

test("admin cannot mutate a direct-message room as managed content", async () => {
  await seedFirestore([
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
    ["organizations/org-1/chatRooms/dm-1", {
      id: "dm-1",
      orgId: "org-1",
      type: "direct",
      participants: ["member-1", "member-2"],
      name: "Direct message",
    }],
  ]);
  const db = testEnv.authenticatedContext("admin").firestore();
  await assertFails(updateDoc(
    doc(db, "organizations/org-1/chatRooms/dm-1"),
    { name: "Admin renamed" },
  ));
});

for (const role of ["platformOwner", "superAdmin", "managerAdmin", "staff"]) {
  test(`${role} can look up, create, and exchange messages in a new direct room`, async () => {
    await seedFirestore([
      ["users/member", user({id: "member", displayName: "Member", role})],
      ["users/peer", user({id: "peer", displayName: "Peer"})],
    ]);
    const memberDb = testEnv.authenticatedContext("member").firestore();
    const peerDb = testEnv.authenticatedContext("peer").firestore();
    const roomId = "dm_member_peer";
    const roomPath = `organizations/org-1/chatRooms/${roomId}`;

    // The installed app reads this deterministic ID before creating the room.
    const missing = await assertSucceeds(getDoc(doc(memberDb, roomPath)));
    assert.equal(missing.exists(), false);
    await assertSucceeds(setDoc(doc(memberDb, roomPath), {
      orgId: "org-1",
      name: "Member & Peer",
      type: "direct",
      participants: ["member", "peer"],
      participantNames: {member: "Member", peer: "Peer"},
      isArchived: false,
      createdAt: serverTimestamp(),
      lastMessage: null,
      lastMessageAt: serverTimestamp(),
      lastMessageBy: null,
    }));
    const existing = await assertSucceeds(getDoc(doc(memberDb, roomPath)));
    assert.equal(existing.exists(), true);
    await assertSucceeds(getDoc(doc(peerDb, roomPath)));

    for (const [senderId, senderName, senderDb, recipientDb] of [
      ["member", "Member", memberDb, peerDb],
      ["peer", "Peer", peerDb, memberDb],
    ]) {
      const messagePath = `${roomPath}/messages/${senderId}-message`;
      await assertSucceeds(setDoc(doc(senderDb, messagePath), {
        chatRoomId: roomId,
        senderId,
        senderName,
        text: "Hello",
        previewText: "Hello",
        createdAt: serverTimestamp(),
        readBy: [senderId],
      }));
      const received = await assertSucceeds(getDoc(doc(recipientDb, messagePath)));
      assert.equal(received.data().text, "Hello");
    }
  });
}

test("missing room lookups require an active organization member", async () => {
  await seedFirestore([
    ["users/member", user({id: "member"})],
    ["users/inactive", user({id: "inactive", isActive: false})],
    ["users/outsider", user({id: "outsider", orgId: "org-2"})],
  ]);
  const roomPath = "organizations/org-1/chatRooms/dm_member_peer";
  for (const uid of ["inactive", "outsider", "missing-profile"]) {
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertFails(getDoc(doc(db, roomPath)));
  }
  await assertFails(getDoc(doc(
    testEnv.unauthenticatedContext().firestore(),
    roomPath,
  )));
  const memberDb = testEnv.authenticatedContext("member").firestore();
  await assertFails(getDoc(doc(
    memberDb,
    "organizations/org-2/chatRooms/dm_member_peer",
  )));
});

test("missing room lookup access does not grant access to existing private rooms", async () => {
  await seedFirestore([
    ["users/outsider", user({id: "outsider"})],
    ["organizations/org-1/chatRooms/dm_member_peer", {
      orgId: "org-1",
      name: "Member & Peer",
      type: "direct",
      participants: ["member", "peer"],
      isArchived: false,
    }],
  ]);
  const db = testEnv.authenticatedContext("outsider").firestore();
  await assertFails(getDoc(doc(db, "organizations/org-1/chatRooms/dm_member_peer")));
  await assertFails(getDocs(query(
    collection(db, "organizations/org-1/chatRooms"),
    where("orgId", "==", "org-1"),
    where("type", "==", "direct"),
  )));
  await assertFails(getDoc(doc(
    db,
    "organizations/org-1/chatRooms/dm_member_peer/messages/missing-message",
  )));
});

test("direct rooms reject shared-room purpose metadata", async () => {
  await seedFirestore([
    ["users/member", user({ id: "member" })],
    ["users/peer", user({ id: "peer" })],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();
  const directRoom = {
    id: "dm-1",
    orgId: "org-1",
    type: "direct",
    accessMode: "participants",
    participants: ["member", "peer"],
    name: "Member & Peer",
  };

  await assertSucceeds(setDoc(
    doc(db, "organizations/org-1/chatRooms/dm-1"),
    directRoom,
  ));
  await assertFails(setDoc(
    doc(db, "organizations/org-1/chatRooms/dm-invalid-purpose"),
    {
      ...directRoom,
      id: "dm-invalid-purpose",
      roomPurpose: "private",
    },
  ));
  await assertFails(setDoc(
    doc(db, "organizations/org-1/chatRooms/dm-shared-purpose"),
    {
      ...directRoom,
      id: "dm-shared-purpose",
      roomPurpose: "group",
    },
  ));
});

test("users can manage only their own chat safety settings", async () => {
  await seedFirestore([
    ["users/member", user({
      id: "member",
      hasAcceptedCommunityGuidelines: false,
    })],
    ["users/other", user({ id: "other" })],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();

  await assertSucceeds(updateDoc(doc(db, "users/member"), {
    blockedUserIds: ["other"],
    hasAcceptedCommunityGuidelines: true,
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    hasAcceptedCommunityGuidelines: false,
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    blockedUserIds: ["member"],
  }));
  await assertFails(updateDoc(doc(db, "users/other"), {
    blockedUserIds: ["member"],
  }));
});

test("users cannot rewrite account email or restore the retired address field", async () => {
  await seedFirestore([
    ["users/member", user({id: "member"})],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();

  await assertSucceeds(updateDoc(doc(db, "users/member"), {
    phone: "555-0100",
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    email: "replacement@example.com",
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    address: "123 Main Street",
  }));
});

test("users can select only a supported announcement delivery preference", async () => {
  await seedFirestore([
    ["users/member", user({id: "member"})],
    ["users/other", user({id: "other"})],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();

  for (const delivery of ["both", "push", "email"]) {
    await assertSucceeds(updateDoc(doc(db, "users/member"), {
      announcementDelivery: delivery,
    }));
  }
  await assertFails(updateDoc(doc(db, "users/member"), {
    announcementDelivery: "none",
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    announcementDelivery: true,
  }));
  await assertFails(updateDoc(doc(db, "users/other"), {
    announcementDelivery: "email",
  }));
});

test("users can update only their own boolean app badge preference", async () => {
  await seedFirestore([
    ["users/member", user({id: "member"})],
    ["users/other", user({id: "other"})],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();

  await assertSucceeds(updateDoc(doc(db, "users/member"), {
    appBadgeEnabled: false,
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    appBadgeEnabled: "no",
  }));
  await assertFails(updateDoc(doc(db, "users/other"), {
    appBadgeEnabled: false,
  }));
  await assertFails(updateDoc(doc(db, "users/member"), {
    unreadChatCount: 99,
  }));
});

test("message reports must reference a readable real message", async () => {
  const room = {
    id: "room-1",
    orgId: "org-1",
    type: "league",
    participants: ["member", "other"],
    name: "Team room",
  };
  const message = {
    chatRoomId: "room-1",
    senderId: "other",
    senderName: "Other",
    text: "Message",
    createdAt: "2026-01-01T00:00:00.000Z",
    readBy: ["other"],
  };
  await seedFirestore([
    ["users/member", user({ id: "member" })],
    ["users/other", user({ id: "other" })],
    ["organizations/org-1/chatRooms/room-1", room],
    ["organizations/org-1/chatRooms/room-1/messages/message-1", message],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();
  const baseReport = {
    orgId: "org-1",
    roomId: "room-1",
    messageId: "message-1",
    reporterId: "member",
    reportedUserId: "other",
    reason: "Harassment or bullying",
    status: "open",
    createdAt: serverTimestamp(),
  };

  await assertSucceeds(setDoc(
    doc(db, "organizations/org-1/messageReports/report-1"),
    baseReport,
  ));
  await assertFails(setDoc(
    doc(db, "organizations/org-1/messageReports/report-2"),
    { ...baseReport, messageId: "missing" },
  ));
  await assertFails(setDoc(
    doc(db, "organizations/org-1/messageReports/report-3"),
    { ...baseReport, reportedUserId: "forged" },
  ));
});

test("direct room messages remain private when admins can inspect room metadata", async () => {
  const dm = {
    id: "dm-1",
    orgId: "org-1",
    type: "direct",
    participants: ["member", "peer"],
    participantNames: {member: "Member", peer: "Peer"},
    name: "Member & Peer",
    isArchived: false,
    lastMessage: "Private preview",
  };
  await seedFirestore([
    ["users/member", user({id: "member", displayName: "Member"})],
    ["users/peer", user({id: "peer", displayName: "Peer"})],
    ["users/outsider", user({id: "outsider", displayName: "Outsider"})],
    ["users/admin", user({
      id: "admin",
      displayName: "Admin",
      role: "superAdmin",
    })],
    ["organizations/org-1/chatRooms/dm-1", dm],
    ["organizations/org-1/chatRooms/dm-1/messages/message-1", {
      chatRoomId: "dm-1",
      senderId: "member",
      senderName: "Member",
      text: "Private message",
      previewText: "Private message",
      createdAt: "2026-01-01T00:00:00.000Z",
      readBy: ["member"],
    }],
  ]);

  const participantDb = testEnv.authenticatedContext("member").firestore();
  const outsiderDb = testEnv.authenticatedContext("outsider").firestore();
  const adminDb = testEnv.authenticatedContext("admin").firestore();
  await assertSucceeds(getDoc(doc(
    participantDb,
    "organizations/org-1/chatRooms/dm-1",
  )));
  await assertFails(getDoc(doc(
    outsiderDb,
    "organizations/org-1/chatRooms/dm-1",
  )));
  await assertSucceeds(getDoc(doc(
    adminDb,
    "organizations/org-1/chatRooms/dm-1",
  )));
  await assertSucceeds(getDoc(doc(
    participantDb,
    "organizations/org-1/chatRooms/dm-1/messages/message-1",
  )));
  await assertFails(getDoc(doc(
    adminDb,
    "organizations/org-1/chatRooms/dm-1/messages/message-1",
  )));
  await assertSucceeds(getDocs(query(
    collection(participantDb, "organizations/org-1/chatRooms"),
    where("orgId", "==", "org-1"),
    where("type", "==", "direct"),
    where("isArchived", "==", false),
    where("participants", "array-contains", "member"),
  )));
  await assertFails(getDocs(query(
    collection(outsiderDb, "organizations/org-1/chatRooms"),
    where("orgId", "==", "org-1"),
    where("type", "==", "direct"),
    where("isArchived", "==", false),
  )));
});

test("participant-only Group Chat content is limited to selected people", async () => {
  const group = {
    id: "leadership",
    orgId: "org-1",
    type: "event",
    roomPurpose: "group",
    accessMode: "participants",
    leagueId: null,
    hubId: "__participant_group__",
    teamId: "__participant_group__",
    hubIds: [],
    teamIds: [],
    additionalMemberIds: [],
    participants: ["member", "manager"],
    name: "Leadership",
    isArchived: false,
  };
  await seedFirestore([
    ["users/member", user({id: "member", displayName: "Member"})],
    ["users/manager", user({
      id: "manager",
      displayName: "Manager",
      role: "managerAdmin",
      hubIds: ["hub-1"],
    })],
    ["users/outsider", user({id: "outsider", displayName: "Outsider"})],
    ["users/admin", user({
      id: "admin",
      displayName: "Admin",
      role: "superAdmin",
    })],
    ["organizations/org-1/chatRooms/leadership", group],
    ["organizations/org-1/chatRooms/leadership/messages/message-1", {
      chatRoomId: "leadership",
      senderId: "member",
      senderName: "Member",
      text: "Private leadership message",
      previewText: "Private leadership message",
      createdAt: "2026-01-01T00:00:00.000Z",
      readBy: ["member"],
    }],
  ]);

  const participantDb = testEnv.authenticatedContext("manager").firestore();
  const outsiderDb = testEnv.authenticatedContext("outsider").firestore();
  const adminDb = testEnv.authenticatedContext("admin").firestore();
  const roomPath = "organizations/org-1/chatRooms/leadership";
  const messagePath = `${roomPath}/messages/message-1`;

  await assertSucceeds(getDoc(doc(participantDb, roomPath)));
  await assertFails(getDoc(doc(outsiderDb, roomPath)));
  // Admin Portal users can inspect and manage room metadata, but content stays
  // private unless the admin is explicitly selected.
  await assertSucceeds(getDoc(doc(adminDb, roomPath)));
  await assertSucceeds(getDoc(doc(participantDb, messagePath)));
  await assertFails(getDoc(doc(outsiderDb, messagePath)));
  await assertFails(getDoc(doc(adminDb, messagePath)));
  const participantMessage = {
    chatRoomId: "leadership",
    senderId: "manager",
    senderName: "Manager",
    text: "Selected people can post",
    previewText: "Selected people can post",
    createdAt: serverTimestamp(),
    readBy: ["manager"],
  };
  await assertSucceeds(setDoc(
    doc(participantDb, `${roomPath}/messages/message-2`),
    participantMessage,
  ));
  await assertFails(setDoc(
    doc(adminDb, `${roomPath}/messages/admin-message`),
    {
      ...participantMessage,
      senderId: "admin",
      senderName: "Admin",
      readBy: ["admin"],
    },
  ));

  const rooms = collection(
    participantDb,
    "organizations/org-1/chatRooms",
  );
  const snapshot = await assertSucceeds(getDocs(query(
    rooms,
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "==", "event"),
    where("accessMode", "==", "participants"),
    where("participants", "array-contains", "manager"),
  )));
  assert.deepEqual(snapshot.docs.map((item) => item.id), ["leadership"]);

  await assertFails(setDoc(
    doc(adminDb, "organizations/org-1/chatRooms/forged-private-group"),
    {...group, id: "forged-private-group", participants: ["admin", "member"]},
  ));
  await assertFails(updateDoc(doc(adminDb, roomPath), {
    participants: ["member", "manager", "admin"],
  }));
});

test("staff can send constrained messages only to readable rooms", async () => {
  const leagueRoom = {
    id: "league-room",
    orgId: "org-1",
    type: "league",
    leagueId: "league-1",
    hubId: null,
    teamId: null,
    participants: [],
    name: "League room",
    isArchived: false,
  };
  const directRoom = {
    id: "direct-room",
    orgId: "org-1",
    type: "direct",
    participants: ["member", "peer"],
    name: "Member & Peer",
    isArchived: false,
  };
  await seedFirestore([
    ["users/member", user({
      id: "member",
      displayName: "Member",
      leagueIds: ["league-1"],
      blockedUserIds: [],
    })],
    ["users/peer", user({
      id: "peer",
      displayName: "Peer",
      leagueIds: ["league-1"],
      blockedUserIds: [],
    })],
    ["users/outsider", user({id: "outsider", displayName: "Outsider"})],
    ["organizations/org-1/chatRooms/league-room", leagueRoom],
    ["organizations/org-1/chatRooms/direct-room", directRoom],
  ]);
  const memberDb = testEnv.authenticatedContext("member").firestore();
  const peerDb = testEnv.authenticatedContext("peer").firestore();
  const validMessage = (roomId, senderId, senderName, text = "Hello") => ({
    chatRoomId: roomId,
    senderId,
    senderName,
    text,
    previewText: text,
    createdAt: serverTimestamp(),
    readBy: [senderId],
  });

  await assertSucceeds(setDoc(doc(
    memberDb,
    "organizations/org-1/chatRooms/league-room/messages/message-1",
  ), validMessage("league-room", "member", "Member")));
  await assertSucceeds(setDoc(doc(
    memberDb,
    "organizations/org-1/chatRooms/direct-room/messages/message-1",
  ), validMessage("direct-room", "member", "Member")));
  await assertSucceeds(setDoc(doc(
    peerDb,
    "organizations/org-1/chatRooms/direct-room/messages/message-2",
  ), validMessage("direct-room", "peer", "Peer")));
  await assertFails(setDoc(doc(
    memberDb,
    "organizations/org-1/chatRooms/direct-room/messages/forged",
  ), {
    ...validMessage("direct-room", "member", "Member"),
    previewText: "Different private preview",
  }));
  await assertFails(setDoc(doc(
    memberDb,
    "organizations/org-1/chatRooms/direct-room/messages/oversized",
  ), validMessage("direct-room", "member", "Member", "x".repeat(4001))));

  await updateDoc(doc(peerDb, "users/peer"), {blockedUserIds: ["member"]});
  await assertFails(setDoc(doc(
    memberDb,
    "organizations/org-1/chatRooms/direct-room/messages/blocked",
  ), validMessage("direct-room", "member", "Member")));
});

test("room members can change only their own supported message reactions", async () => {
  const room = {
    id: "league-room",
    orgId: "org-1",
    type: "league",
    leagueId: "league-1",
    hubId: null,
    teamId: null,
    participants: [],
    name: "League room",
    isArchived: false,
  };
  const messagePath =
    "organizations/org-1/chatRooms/league-room/messages/message-1";
  await seedFirestore([
    ["users/member", user({
      id: "member",
      displayName: "Member",
      leagueIds: ["league-1"],
    })],
    ["users/peer", user({
      id: "peer",
      displayName: "Peer",
      leagueIds: ["league-1"],
    })],
    ["users/outsider", user({id: "outsider", displayName: "Outsider"})],
    ["organizations/org-1/chatRooms/league-room", room],
    [messagePath, {
      chatRoomId: "league-room",
      senderId: "peer",
      senderName: "Peer",
      text: "React here",
      previewText: "React here",
      createdAt: "2026-01-01T00:00:00.000Z",
      readBy: ["peer"],
    }],
  ]);
  const memberDb = testEnv.authenticatedContext("member").firestore();
  const peerDb = testEnv.authenticatedContext("peer").firestore();
  const outsiderDb = testEnv.authenticatedContext("outsider").firestore();
  const memberMessage = doc(memberDb, messagePath);
  const peerMessage = doc(peerDb, messagePath);

  await assertSucceeds(updateDoc(memberMessage, {
    reactions: {thumbsUp: ["member"]},
  }));
  await assertSucceeds(updateDoc(peerMessage, {
    reactions: {
      thumbsUp: ["member"],
      heart: ["peer"],
    },
  }));
  await assertFails(updateDoc(memberMessage, {
    reactions: {
      thumbsUp: ["member", "outsider"],
      heart: ["peer"],
    },
  }));
  await assertFails(updateDoc(memberMessage, {
    reactions: {
      thumbsUp: ["member"],
      heart: [],
    },
  }));
  await assertFails(updateDoc(memberMessage, {
    reactions: {
      thumbsUp: ["member"],
      heart: ["peer"],
      unsupported: ["member"],
    },
  }));
  await assertFails(updateDoc(memberMessage, {
    text: "Changed with reaction",
    reactions: {
      thumbsUp: ["member"],
      heart: ["peer"],
      fire: ["member"],
    },
  }));
  await assertFails(updateDoc(doc(outsiderDb, messagePath), {
    reactions: {fire: ["outsider"]},
  }));
  await assertSucceeds(updateDoc(memberMessage, {
    reactions: {heart: ["peer"]},
  }));
});

test("shared-room posting follows platform owner, admin, manager, and staff scope", async () => {
  const hubRoom = {
    id: "hub-room",
    orgId: "org-1",
    type: "league",
    leagueId: "league-1",
    hubId: "hub-1",
    teamId: null,
    participants: [],
    name: "Hub - General",
    isArchived: false,
  };
  const teamRoom = {
    ...hubRoom,
    id: "team-room",
    teamId: "team-1",
    name: "Team - General",
  };
  const actors = [
    user({id: "owner", displayName: "Owner", role: "platformOwner", orgId: null}),
    user({id: "admin", displayName: "Admin", role: "superAdmin"}),
    user({id: "manager", displayName: "Manager", role: "managerAdmin", hubIds: ["hub-1"]}),
    user({id: "staff", displayName: "Staff", teamIds: ["team-1"]}),
    user({id: "outsider", displayName: "Outsider"}),
  ];
  await seedFirestore([
    ...actors.map((actor) => [`users/${actor.id}`, actor]),
    ["organizations/org-1/chatRooms/hub-room", hubRoom],
    ["organizations/org-1/chatRooms/team-room", teamRoom],
  ]);

  const post = (actor, roomId) => setDoc(doc(
    testEnv.authenticatedContext(actor.id).firestore(),
    `organizations/org-1/chatRooms/${roomId}/messages/${actor.id}`,
  ), {
    chatRoomId: roomId,
    senderId: actor.id,
    senderName: actor.displayName,
    text: "Hello",
    previewText: "Hello",
    createdAt: serverTimestamp(),
    readBy: [actor.id],
  });

  await assertSucceeds(post(actors[0], "hub-room"));
  await assertSucceeds(post(actors[1], "hub-room"));
  await assertSucceeds(post(actors[2], "hub-room"));
  await assertSucceeds(post(actors[3], "team-room"));
  await assertFails(post(actors[4], "hub-room"));
});

test("room-specific league staff can read and post without inherited assignments", async () => {
  const teamRoom = {
    id: "team-room",
    orgId: "org-1",
    type: "league",
    leagueId: "league-1",
    hubId: "hub-1",
    teamId: "team-1",
    participants: [],
    additionalMemberIds: ["league-staff"],
    name: "Team Room",
    isArchived: false,
  };
  const eventRoom = {
    ...teamRoom,
    id: "event-room",
    type: "event",
    roomPurpose: "event",
    name: "Event Room",
  };
  const directRoom = {
    id: "direct-room",
    orgId: "org-1",
    type: "direct",
    participants: ["member", "peer"],
    additionalMemberIds: ["league-staff"],
    name: "Member and Peer",
    isArchived: false,
  };
  await seedFirestore([
    ["users/league-staff", user({id: "league-staff", displayName: "League Staff"})],
    ["users/outsider", user({id: "outsider", displayName: "Outsider"})],
    ["users/member", user({id: "member", displayName: "Member"})],
    ["users/peer", user({id: "peer", displayName: "Peer"})],
    ["users/admin", user({id: "admin", role: "superAdmin"})],
    ["organizations/org-1/chatRooms/team-room", teamRoom],
    ["organizations/org-1/chatRooms/event-room", eventRoom],
    ["organizations/org-1/chatRooms/direct-room", directRoom],
  ]);

  const staffDb = testEnv.authenticatedContext("league-staff").firestore();
  const outsiderDb = testEnv.authenticatedContext("outsider").firestore();
  const roomPath = "organizations/org-1/chatRooms/team-room";
  await assertSucceeds(getDoc(doc(staffDb, roomPath)));
  await assertFails(getDoc(doc(outsiderDb, roomPath)));
  await assertFails(getDoc(doc(
    staffDb,
    "organizations/org-1/chatRooms/direct-room",
  )));

  const snapshot = await assertSucceeds(getDocs(query(
    collection(staffDb, "organizations/org-1/chatRooms"),
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "in", ["league", "event"]),
    where("additionalMemberIds", "array-contains", "league-staff"),
  )));
  assert.deepEqual(snapshot.docs.map((item) => item.id).sort(), [
    "event-room",
    "team-room",
  ]);

  await assertSucceeds(setDoc(doc(
    staffDb,
    `${roomPath}/messages/message-1`,
  ), {
    chatRoomId: "team-room",
    senderId: "league-staff",
    senderName: "League Staff",
    text: "Hello",
    previewText: "Hello",
    createdAt: serverTimestamp(),
    readBy: ["league-staff"],
  }));

  const adminDb = testEnv.authenticatedContext("admin").firestore();
  await assertFails(updateDoc(doc(adminDb, roomPath), {
    additionalMemberIds: ["league-staff", "outsider"],
  }));
  await assertFails(setDoc(
    doc(staffDb, "organizations/org-1/chatRooms/forged-room"),
    {...teamRoom, id: "forged-room"},
  ));
});

test("posting requires accepted community guidelines", async () => {
  await seedFirestore([
    ["users/member", user({
      id: "member",
      displayName: "Member",
      leagueIds: ["league-1"],
      hasAcceptedCommunityGuidelines: false,
    })],
    ["organizations/org-1/chatRooms/league-room", {
      id: "league-room",
      orgId: "org-1",
      type: "league",
      leagueId: "league-1",
      hubId: null,
      teamId: null,
      participants: [],
      name: "League room",
      isArchived: false,
    }],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();
  const messageRef = doc(
    db,
    "organizations/org-1/chatRooms/league-room/messages/message-1",
  );
  const message = {
    chatRoomId: "league-room",
    senderId: "member",
    senderName: "Member",
    text: "Hello",
    previewText: "Hello",
    createdAt: serverTimestamp(),
    readBy: ["member"],
  };

  await assertFails(setDoc(messageRef, message));
  await assertSucceeds(updateDoc(doc(db, "users/member"), {
    hasAcceptedCommunityGuidelines: true,
  }));
  await assertSucceeds(setDoc(messageRef, message));
});

test("malformed team rooms cannot fall through to league visibility", async () => {
  await seedFirestore([
    ["users/member", user({
      id: "member",
      displayName: "Member",
      leagueIds: ["league-1"],
      teamIds: [],
    })],
    ["organizations/org-1/chatRooms/malformed", {
      id: "malformed",
      orgId: "org-1",
      type: "league",
      leagueId: "league-1",
      hubId: null,
      teamId: "private-team",
      participants: [],
      name: "Private team room",
      isArchived: false,
      lastMessage: "Private",
    }],
  ]);
  const db = testEnv.authenticatedContext("member").firestore();
  await assertFails(getDoc(doc(
    db,
    "organizations/org-1/chatRooms/malformed",
  )));
});

test("scoped room list query shapes return only readable metadata", async () => {
  const room = (id, overrides) => ({
    id,
    orgId: "org-1",
    type: "league",
    leagueId: null,
    hubId: null,
    teamId: null,
    participants: [],
    name: id,
    isArchived: false,
    ...overrides,
  });
  await seedFirestore([
    ["users/member", user({
      id: "member",
      displayName: "Member",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
      teamIds: ["team-1"],
    })],
    ["organizations/org-1/chatRooms/unscoped", room("unscoped", {})],
    ["organizations/org-1/chatRooms/league", room("league", {
      leagueId: "league-1",
    })],
    ["organizations/org-1/chatRooms/hub", room("hub", {
      leagueId: "league-1",
      hubId: "hub-1",
    })],
    ["organizations/org-1/chatRooms/team", room("team", {
      leagueId: "league-1",
      hubId: "hub-1",
      teamId: "team-1",
    })],
    ["organizations/org-1/chatRooms/private", room("private", {
      leagueId: "league-2",
      hubId: "hub-2",
      teamId: "team-2",
    })],
  ]);
  const rooms = collection(
    testEnv.authenticatedContext("member").firestore(),
    "organizations/org-1/chatRooms",
  );
  const base = [
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "in", ["league", "event"]),
  ];
  const snapshots = await Promise.all([
    assertSucceeds(getDocs(query(
      rooms,
      ...base,
      where("hubId", "==", null),
      where("teamId", "==", null),
      where("leagueId", "==", null),
    ))),
    assertSucceeds(getDocs(query(
      rooms,
      ...base,
      where("hubId", "==", null),
      where("teamId", "==", null),
      where("leagueId", "in", ["league-1"]),
    ))),
    assertSucceeds(getDocs(query(
      rooms,
      ...base,
      where("hubId", "in", ["hub-1"]),
    ))),
    assertSucceeds(getDocs(query(
      rooms,
      ...base,
      where("teamId", "in", ["team-1"]),
    ))),
  ]);
  assert.deepEqual(
    snapshots.map((snapshot) => snapshot.docs.map((item) => item.id)),
    [["unscoped"], ["league"], ["hub", "team"], ["team"]],
  );
  await assertFails(getDocs(query(
    rooms,
    ...base,
    where("hubId", "in", ["hub-2"]),
  )));
});

test("multi-team Event Rooms are limited to selected teams and Hub managers", async () => {
  const multiTeamRoom = {
    id: "showcase",
    orgId: "org-1",
    type: "event",
    roomPurpose: "event",
    leagueId: "league-1",
    // Singular sentinels keep released client queries fail-closed.
    hubId: "__multi_team__",
    teamId: "__multi_team__",
    hubIds: ["hub-1", "hub-2"],
    teamIds: ["team-1", "team-2"],
    participants: ["admin", "team-1-member", "team-2-member"],
    name: "Provincial Showcase",
    isArchived: false,
  };
  await seedFirestore([
    ["organizations/org-1/leagues/league-1", {
      id: "league-1",
      orgId: "org-1",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-1", {
      id: "hub-1",
      leagueId: "league-1",
      orgId: "org-1",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-2", {
      id: "hub-2",
      leagueId: "league-1",
      orgId: "org-1",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-1/teams/team-1", {
      id: "team-1",
      hubId: "hub-1",
      leagueId: "league-1",
      orgId: "org-1",
    }],
    ["organizations/org-1/leagues/league-1/hubs/hub-2/teams/team-2", {
      id: "team-2",
      hubId: "hub-2",
      leagueId: "league-1",
      orgId: "org-1",
    }],
    ["users/admin", user({id: "admin", role: "superAdmin"})],
    ["users/hub-manager", user({
      id: "hub-manager",
      role: "managerAdmin",
      hubIds: ["hub-2"],
    })],
    ["users/hub-staff", user({
      id: "hub-staff",
      role: "staff",
      hubIds: ["hub-1"],
    })],
    ["users/all-hubs-manager", user({
      id: "all-hubs-manager",
      role: "managerAdmin",
      hubIds: ["hub-1", "hub-2"],
    })],
    ["users/team-1-member", user({
      id: "team-1-member",
      leagueIds: ["league-1"],
      teamIds: ["team-1"],
    })],
    ["users/team-2-member", user({
      id: "team-2-member",
      leagueIds: ["league-1"],
      teamIds: ["team-2"],
    })],
    ["users/league-only", user({
      id: "league-only",
      leagueIds: ["league-1"],
    })],
    ["organizations/org-1/chatRooms/showcase", multiTeamRoom],
  ]);

  const roomPath = "organizations/org-1/chatRooms/showcase";
  for (const userId of [
    "admin",
    "hub-manager",
    "team-1-member",
    "team-2-member",
  ]) {
    const db = testEnv.authenticatedContext(userId).firestore();
    await assertSucceeds(getDoc(doc(db, roomPath)));
  }
  await assertFails(getDoc(doc(
    testEnv.authenticatedContext("league-only").firestore(),
    roomPath,
  )));
  await assertFails(getDoc(doc(
    testEnv.authenticatedContext("hub-staff").firestore(),
    roomPath,
  )));

  const legacyHubRooms = collection(
    testEnv.authenticatedContext("hub-staff").firestore(),
    "organizations/org-1/chatRooms",
  );
  const legacyHubSnapshot = await assertSucceeds(getDocs(query(
    legacyHubRooms,
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "in", ["league", "event"]),
    where("hubId", "in", ["hub-1"]),
  )));
  assert.deepEqual(
    legacyHubSnapshot.docs.map((item) => item.id),
    [],
  );

  const legacyTeamRooms = collection(
    testEnv.authenticatedContext("team-1-member").firestore(),
    "organizations/org-1/chatRooms",
  );
  const legacyTeamSnapshot = await assertSucceeds(getDocs(query(
    legacyTeamRooms,
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "in", ["league", "event"]),
    where("teamId", "in", ["team-1"]),
  )));
  assert.deepEqual(
    legacyTeamSnapshot.docs.map((item) => item.id),
    [],
  );

  const selectedTeamRooms = collection(
    testEnv.authenticatedContext("team-2-member").firestore(),
    "organizations/org-1/chatRooms",
  );
  const selectedTeamSnapshot = await assertSucceeds(getDocs(query(
    selectedTeamRooms,
    where("orgId", "==", "org-1"),
    where("isArchived", "==", false),
    where("type", "==", "event"),
    where("teamIds", "array-contains-any", ["team-2"]),
  )));
  assert.deepEqual(
    selectedTeamSnapshot.docs.map((item) => item.id),
    ["showcase"],
  );

  const managerDb = testEnv.authenticatedContext("all-hubs-manager").firestore();
  // Multi-team creation must go through the server-authoritative callable,
  // even when all submitted Hub IDs appear to be assigned.
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/chatRooms/manager-showcase"),
    {...multiTeamRoom, id: "manager-showcase"},
  ));
  await assertFails(setDoc(
    doc(
      testEnv.authenticatedContext("hub-manager").firestore(),
      "organizations/org-1/chatRooms/partial-manager-showcase",
    ),
    {...multiTeamRoom, id: "partial-manager-showcase"},
  ));
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/chatRooms/forged-team-showcase"),
    {
      ...multiTeamRoom,
      id: "forged-team-showcase",
      hubIds: ["hub-1", "hub-2"],
      teamIds: ["team-1", "outside-team"],
    },
  ));
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/chatRooms/group-with-team-arrays"),
    {
      ...multiTeamRoom,
      id: "group-with-team-arrays",
      roomPurpose: "group",
    },
  ));
  await assertFails(setDoc(
    doc(managerDb, "organizations/org-1/chatRooms/mismatched-sentinel"),
    {
      ...multiTeamRoom,
      id: "mismatched-sentinel",
      teamId: "other-team",
    },
  ));
  await assertSucceeds(updateDoc(
    doc(managerDb, roomPath),
    {name: "Renamed Provincial Showcase"},
  ));
  await assertFails(updateDoc(
    doc(
      testEnv.authenticatedContext("hub-manager").firestore(),
      roomPath,
    ),
    {name: "Out-of-scope rename"},
  ));

  const teamTwoStorage = testEnv
    .authenticatedContext("team-2-member")
    .storage();
  await assertSucceeds(uploadBytes(
    ref(
      teamTwoStorage,
      "orgs/org-1/chat/showcase/room-images/team-2-member/showcase.png",
    ),
    new Uint8Array([1]),
    {contentType: "image/png"},
  ));
  await assertFails(uploadBytes(
    ref(
      teamTwoStorage,
      "orgs/org-1/chat/showcase/room-images/team-1-member/wrong-user.png",
    ),
    new Uint8Array([1]),
    {contentType: "image/png"},
  ));
  await assertFails(uploadBytes(
    ref(
      teamTwoStorage,
      "orgs/org-1/chat/showcase/room-images/team-2-member/not-an-image.txt",
    ),
    new Uint8Array([1]),
    {contentType: "text/plain"},
  ));
  await assertFails(uploadBytes(
    ref(
      testEnv.authenticatedContext("league-only").storage(),
      "orgs/org-1/chat/showcase/attachments/league-only/forbidden.txt",
    ),
    new Uint8Array([1]),
  ));
  await assertFails(uploadBytes(
    ref(
      testEnv.authenticatedContext("hub-staff").storage(),
      "orgs/org-1/chat/showcase/room-images/hub-staff/forbidden.png",
    ),
    new Uint8Array([1]),
    {contentType: "image/png"},
  ));
});

test("Structure-managed General room identity is server-owned", async () => {
  const generalRoom = {
    id: "hub-general",
    orgId: "org-1",
    type: "league",
    leagueId: "league-1",
    hubId: "hub-1",
    teamId: null,
    participants: [],
    name: "Calgary - General",
    roomIconName: "hub",
    roomImageUrl: "https://example.com/calgary.png",
    isArchived: false,
  };
  await seedFirestore([
    ["organizations/org-1", { id: "org-1", ownerId: "owner" }],
    ["organizations/org-1/leagues/league-1", { id: "league-1", orgId: "org-1" }],
    ["organizations/org-1/leagues/league-1/hubs/hub-1", {
      id: "hub-1",
      orgId: "org-1",
      leagueId: "league-1",
      name: "Calgary",
      logoUrl: "https://example.com/calgary.png",
      iconName: null,
    }],
    ["organizations/org-1/chatRooms/hub-general", generalRoom],
    ["organizations/org-1/chatRooms/event-room", {
      ...generalRoom,
      id: "event-room",
      type: "event",
      name: "Hub event",
    }],
    ["users/owner", user({ id: "owner", role: "platformOwner" })],
    ["users/admin", user({ id: "admin", role: "superAdmin" })],
    ["users/manager", user({
      id: "manager",
      role: "managerAdmin",
      leagueIds: ["league-1"],
      hubIds: ["hub-1"],
    })],
    ["users/staff", user({ id: "staff", role: "staff" })],
  ]);

  for (const userId of ["owner", "admin", "manager", "staff"]) {
    const userDb = testEnv.authenticatedContext(userId).firestore();
    const roomRef = doc(
      userDb,
      "organizations/org-1/chatRooms/hub-general",
    );
    await assertFails(updateDoc(roomRef, { name: "Drifted name" }));
    await assertFails(updateDoc(roomRef, { roomImageUrl: null }));
    await assertFails(setDoc(
      doc(userDb, `organizations/org-1/chatRooms/forged-${userId}`),
      { ...generalRoom, id: `forged-${userId}` },
    ));
  }

  const managerRoom = doc(
    testEnv.authenticatedContext("manager").firestore(),
    "organizations/org-1/chatRooms/hub-general",
  );
  await assertSucceeds(updateDoc(managerRoom, { isArchived: true }));
  await assertFails(updateDoc(managerRoom, {
    type: "event",
    name: "Detached event",
    hubId: null,
  }));
  await assertFails(updateDoc(
    doc(
      testEnv.authenticatedContext("manager").firestore(),
      "organizations/org-1/chatRooms/event-room",
    ),
    { type: "league" },
  ));

  const groupRoomRef = doc(
    testEnv.authenticatedContext("manager").firestore(),
    "organizations/org-1/chatRooms/group-room",
  );
  await assertSucceeds(setDoc(groupRoomRef, {
    ...generalRoom,
    id: "group-room",
    type: "event",
    roomPurpose: "group",
    name: "Hub Leadership",
  }));
  await assertFails(setDoc(
    doc(
      testEnv.authenticatedContext("manager").firestore(),
      "organizations/org-1/chatRooms/invalid-purpose",
    ),
    {
      ...generalRoom,
      id: "invalid-purpose",
      type: "event",
      roomPurpose: "private",
      name: "Invalid purpose",
    },
  ));
  await assertFails(setDoc(
    doc(
      testEnv.authenticatedContext("manager").firestore(),
      "organizations/org-1/chatRooms/invalid-purpose-type",
    ),
    {
      ...generalRoom,
      id: "invalid-purpose-type",
      type: "league",
      roomPurpose: "group",
      name: "Invalid purpose type",
    },
  ));
  await assertFails(updateDoc(groupRoomRef, { roomPurpose: "event" }));

  const legacyRoom = {
    orgId: "org-1",
    name: "Calgary – General",
    type: "league",
    leagueId: "league-1",
    hubId: "hub-1",
    teamId: null,
    participants: [],
    isArchived: false,
    createdAt: serverTimestamp(),
    lastMessage: null,
    lastMessageAt: serverTimestamp(),
    lastMessageBy: null,
    roomIconName: null,
    roomImageUrl: "https://example.com/calgary.png",
  };
  await assertSucceeds(setDoc(
    doc(
      testEnv.authenticatedContext("manager").firestore(),
      "organizations/org-1/chatRooms/legacy-hub-room",
    ),
    legacyRoom,
  ));
  await assertFails(setDoc(
    doc(
      testEnv.authenticatedContext("manager").firestore(),
      "organizations/org-1/chatRooms/forged-legacy-hub-room",
    ),
    { ...legacyRoom, name: "Wrong name – General" },
  ));
});

const sharedAccountUid = "shared-account";
const hslOrgId = "silent-ice-hsl";
const fslOrgId = "silent-ice-fsl";
const portalId = (uid, orgId) => "portal-" + require("node:crypto").createHash("sha256")
  .update(uid).update("\0").update(orgId).digest("hex");
const hslProfileId = portalId(sharedAccountUid, hslOrgId);
const fslProfileId = portalId(sharedAccountUid, fslOrgId);
const portalClaims = (orgId, profileId) => ({portalOrgId: orgId, portalProfileId: profileId});

async function seedScopedPortalActors(hslOverrides = {}) {
  const createdAt = "2026-01-01T00:00:00.000Z";
  await seedFirestore([
    ["users/" + sharedAccountUid, user({id: sharedAccountUid, role: "superAdmin"})],
    ["users/platform-operator", user({id: "platform-operator", orgId: null, role: "platformOwner"})],
    ["users/" + hslProfileId, user({
      id: hslProfileId,
      orgId: hslOrgId,
      displayName: "HSL Member",
      portalIdentityUid: sharedAccountUid,
      ...hslOverrides,
    })],
    ["users/" + fslProfileId, user({
      id: fslProfileId,
      orgId: fslOrgId,
      portalIdentityUid: sharedAccountUid,
      role: "managerAdmin",
      hubIds: ["fsl-hub"],
    })],
    ["users/hsl-recipient", user({id: "hsl-recipient", orgId: hslOrgId})],
    ["organizations/org-1", {id: "org-1", name: "Legacy", ownerId: "platform-operator", createdAt}],
    ["organizations/" + hslOrgId, {id: hslOrgId, name: "HSL", ownerId: "platform-operator", createdAt}],
    ["organizations/" + fslOrgId, {id: fslOrgId, name: "FSL", ownerId: "platform-operator", createdAt}],
    ["organizations/" + hslOrgId + "/auditLogs/audit", {action: "test"}],
    ["organizations/" + hslOrgId + "/chatRooms/direct", {
      orgId: hslOrgId, type: "direct", participants: [hslProfileId, "hsl-recipient"],
    }],
    ["organizations/org-1/chatRooms/misplaced", {
      orgId: hslOrgId, type: "direct", participants: [hslProfileId, "hsl-recipient"],
    }],
    ["organizations/" + fslOrgId + "/policies/policy", {
      id: "policy", orgId: fslOrgId, hubId: "fsl-hub", uploadedBy: fslProfileId,
    }],
  ]);
}

test("one Firebase UID can have three independently authorized profile sessions", async () => {
  await seedScopedPortalActors();
  const legacy = testEnv.authenticatedContext(sharedAccountUid).firestore();
  const hsl = testEnv.authenticatedContext(sharedAccountUid, portalClaims(hslOrgId, hslProfileId)).firestore();
  const fsl = testEnv.authenticatedContext(sharedAccountUid, portalClaims(fslOrgId, fslProfileId)).firestore();
  const owner = testEnv.authenticatedContext("platform-operator").firestore();

  await assertSucceeds(getDoc(doc(legacy, "organizations/org-1")));
  await assertFails(getDoc(doc(legacy, "organizations/" + hslOrgId)));
  await assertSucceeds(getDoc(doc(owner, "organizations/" + hslOrgId)));
  await assertSucceeds(getDoc(doc(hsl, "users/" + hslProfileId)));
  await assertFails(getDoc(doc(hsl, "users/" + sharedAccountUid)));
  await assertFails(getDoc(doc(hsl, "users/" + fslProfileId)));
  await assertSucceeds(getDoc(doc(hsl, "organizations/" + hslOrgId)));
  await assertFails(getDoc(doc(hsl, "organizations/org-1")));
  await assertFails(getDoc(doc(hsl, "organizations/" + fslOrgId)));
  await assertFails(getDoc(doc(hsl, "organizations/org-1/chatRooms/misplaced")));
  await assertFails(getDoc(doc(hsl, "organizations/" + hslOrgId + "/auditLogs/audit")));
  await assertFails(updateDoc(doc(hsl, "organizations/" + hslOrgId), {name: "Role leak"}));
  await assertSucceeds(getDoc(doc(fsl, "organizations/" + fslOrgId)));
  await assertFails(getDoc(doc(fsl, "organizations/" + hslOrgId)));
  await assertFails(updateDoc(doc(fsl, "organizations/" + fslOrgId), {name: "Manager escalation"}));

  const messagePath = "organizations/" + hslOrgId + "/chatRooms/direct/messages/";
  const ownMessage = (senderId) => ({
    chatRoomId: "direct", senderId, senderName: "HSL Member", text: "Hello",
    previewText: "Hello", createdAt: serverTimestamp(), readBy: [senderId],
  });
  await assertSucceeds(setDoc(doc(hsl, messagePath + "member"), ownMessage(hslProfileId)));
  await assertFails(setDoc(doc(hsl, messagePath + "legacy"), ownMessage(sharedAccountUid)));
  await assertFails(setDoc(doc(hsl, messagePath + "other"), ownMessage(fslProfileId)));
});

test("scoped Firestore claims fail closed without falling through to the legacy profile", async () => {
  await seedScopedPortalActors();
  for (const claims of [
    {portalOrgId: hslOrgId},
    {portalProfileId: hslProfileId},
    portalClaims("org-1", hslProfileId),
    portalClaims(hslOrgId, fslProfileId),
    portalClaims(hslOrgId, sharedAccountUid),
    portalClaims(hslOrgId, "../legacy"),
    portalClaims(hslOrgId, portalId("missing", hslOrgId)),
  ]) {
    const db = testEnv.authenticatedContext(sharedAccountUid, claims).firestore();
    await assertFails(getDoc(doc(db, "organizations/org-1")));
    await assertFails(getDoc(doc(db, "organizations/" + hslOrgId)));
  }
  const wrongUid = testEnv.authenticatedContext("wrong-account", portalClaims(hslOrgId, hslProfileId)).firestore();
  await assertFails(getDoc(doc(wrongUid, "users/" + hslProfileId)));
  const rawBoundProfile = testEnv.authenticatedContext(hslProfileId).firestore();
  await assertFails(getDoc(doc(rawBoundProfile, "organizations/" + hslOrgId)));
  const current = testEnv.authenticatedContext(sharedAccountUid, portalClaims(hslOrgId, hslProfileId)).firestore();
  for (const override of [{role: "platformOwner"}, {isActive: false}, {portalIdentityUid: "other-account"}]) {
    await seedScopedPortalActors(override);
    await assertFails(getDoc(doc(current, "organizations/" + hslOrgId)));
    await assertFails(getDoc(doc(current, "organizations/org-1")));
    await assertFails(getDoc(doc(current, "users/" + hslProfileId)));
  }
});

test("only server writes can bind or replace portal account identities", async () => {
  await seedScopedPortalActors({role: "superAdmin"});
  const hsl = testEnv.authenticatedContext(sharedAccountUid, portalClaims(hslOrgId, hslProfileId)).firestore();
  const owner = testEnv.authenticatedContext("platform-operator").firestore();
  await assertSucceeds(updateDoc(doc(hsl, "organizations/" + hslOrgId), {name: "HSL Portal"}));
  await assertSucceeds(getDoc(doc(hsl, "organizations/" + hslOrgId + "/auditLogs/audit")));
  await assertSucceeds(updateDoc(doc(hsl, "users/" + hslProfileId), {displayName: "Updated"}));
  await assertFails(updateDoc(doc(hsl, "users/" + hslProfileId), {portalIdentityUid: "other"}));
  await assertFails(updateDoc(doc(owner, "users/" + hslProfileId), {portalIdentityUid: "other"}));
  await assertFails(updateDoc(doc(hsl, "users/" + hslProfileId), {orgId: fslOrgId}));
  await assertFails(updateDoc(doc(hsl, "users/" + hslProfileId), {role: "platformOwner"}));

  const expiresAt = Timestamp.fromMillis(Date.now() + 60 * 60 * 1000);
  await seedFirestore([
    ["organizations/org-1/invitations/jphl", {
      orgId: "org-1", role: "staff", email: "invitee@example.com",
      leagueIds: [], hubIds: [], teamIds: [], status: "pending", token: "legacy-token", expiresAt,
    }],
    ["organizations/" + hslOrgId + "/invitations/hsl", {
      orgId: hslOrgId, role: "staff", email: "invitee@example.com",
      leagueIds: [], hubIds: [], teamIds: [], status: "pending", token: "portal-token", expiresAt,
    }],
  ]);
  const invitee = testEnv.authenticatedContext("invitee", {email: "invitee@example.com"}).firestore();
  const signup = user({id: "invitee", email: "invitee@example.com"});
  await assertFails(setDoc(doc(invitee, "users/invitee"), {
    ...signup, acceptedInvitationId: "jphl", portalIdentityUid: "forged",
  }));
  await assertFails(setDoc(doc(invitee, "users/invitee"), {
    ...signup, acceptedInvitationId: "hsl", orgId: hslOrgId,
  }));
  await assertFails(updateDoc(doc(invitee, "organizations/" + hslOrgId + "/invitations/hsl"), {status: "accepted"}));
  await assertSucceeds(setDoc(doc(invitee, "users/invitee"), {...signup, acceptedInvitationId: "jphl"}));
});

test("Storage enforces the verified portal profile path and scoped role", async () => {
  await seedScopedPortalActors();
  const hsl = testEnv.authenticatedContext(sharedAccountUid, portalClaims(hslOrgId, hslProfileId)).storage();
  const fsl = testEnv.authenticatedContext(sharedAccountUid, portalClaims(fslOrgId, fslProfileId)).storage();
  const legacy = testEnv.authenticatedContext(sharedAccountUid).storage();
  const wrongUid = testEnv.authenticatedContext("wrong-account", portalClaims(hslOrgId, hslProfileId)).storage();
  const broken = testEnv.authenticatedContext(sharedAccountUid, {portalOrgId: hslOrgId}).storage();
  const upload = (scope, file, contentType = "image/jpeg") =>
    uploadBytes(ref(scope, file), new Uint8Array([1, 2, 3]), {contentType});

  await assertSucceeds(upload(legacy, "orgs/org-1/avatars/" + sharedAccountUid + ".jpg"));
  await assertSucceeds(upload(hsl, "orgs/" + hslOrgId + "/avatars/" + hslProfileId + ".jpg"));
  await assertFails(upload(hsl, "orgs/" + hslOrgId + "/avatars/" + sharedAccountUid + ".jpg"));
  await assertFails(upload(hsl, "orgs/org-1/avatars/" + hslProfileId + ".jpg"));
  await assertFails(upload(wrongUid, "orgs/" + hslOrgId + "/avatars/" + hslProfileId + ".jpg"));
  await assertFails(upload(broken, "orgs/org-1/avatars/" + sharedAccountUid + ".jpg"));
  await assertSucceeds(upload(hsl, "orgs/" + hslOrgId + "/chat/direct/attachments/" + hslProfileId + "/file.jpg"));
  await assertFails(upload(hsl, "orgs/" + hslOrgId + "/chat/direct/attachments/" + sharedAccountUid + "/file.jpg"));
  await assertSucceeds(upload(fsl, "organizations/" + fslOrgId + "/policies/policy/policy.pdf", "application/pdf"));
  await assertFails(upload(hsl, "organizations/" + fslOrgId + "/policies/policy/forged.pdf", "application/pdf"));

  await seedScopedPortalActors({isActive: false});
  await assertFails(upload(hsl, "orgs/" + hslOrgId + "/avatars/" + hslProfileId + ".jpg"));
});

test("future account-deletion leases block scoped and legacy access until they expire", async () => {
  const lockedUntil = Timestamp.fromMillis(Date.now() + 3600000);
  const expiredAt = Timestamp.fromMillis(Date.now() - 3600000);
  await seedScopedPortalActors({role: "superAdmin", accountDeletionLockedUntil: lockedUntil});
  await seedFirestore([["users/" + sharedAccountUid, user({
    id: sharedAccountUid, role: "superAdmin", accountDeletionLockedUntil: lockedUntil,
  })]]);

  const activation = testEnv.authenticatedContext(sharedAccountUid, portalClaims(hslOrgId, hslProfileId));
  const legacy = testEnv.authenticatedContext(sharedAccountUid);
  const admin = testEnv.authenticatedContext("platform-operator").firestore();
  const hslDb = activation.firestore();
  const legacyDb = legacy.firestore();
  const uploadAvatar = (context, orgId, id) => uploadBytes(
    ref(context.storage(), "orgs/" + orgId + "/avatars/" + id + ".jpg"),
    new Uint8Array([1]), {contentType: "image/jpeg"},
  );

  await assertSucceeds(getDoc(doc(hslDb, "users/" + hslProfileId)));
  await assertSucceeds(getDoc(doc(legacyDb, "users/" + sharedAccountUid)));
  await assertFails(getDoc(doc(hslDb, "organizations/" + hslOrgId)));
  await assertFails(getDoc(doc(legacyDb, "organizations/org-1")));
  await assertFails(updateDoc(doc(hslDb, "users/" + hslProfileId), {displayName: "While deletion is locked"}));
  await assertFails(updateDoc(doc(legacyDb, "users/" + sharedAccountUid), {displayName: "While deletion is locked"}));
  await assertFails(updateDoc(doc(admin, "users/" + hslProfileId), {accountDeletionLockedUntil: expiredAt}));
  await assertFails(uploadAvatar(activation, hslOrgId, hslProfileId));
  await assertFails(uploadAvatar(legacy, "org-1", sharedAccountUid));

  await seedScopedPortalActors({role: "superAdmin", accountDeletionLockedUntil: "malformed"});
  await assertFails(getDoc(doc(hslDb, "organizations/" + hslOrgId)));
  await assertFails(uploadAvatar(activation, hslOrgId, hslProfileId));

  await seedScopedPortalActors({role: "superAdmin", accountDeletionLockedUntil: expiredAt});
  await seedFirestore([["users/" + sharedAccountUid, user({
    id: sharedAccountUid, role: "superAdmin", accountDeletionLockedUntil: expiredAt,
  })]]);
  await assertSucceeds(getDoc(doc(hslDb, "organizations/" + hslOrgId)));
  await assertSucceeds(getDoc(doc(legacyDb, "organizations/org-1")));
  await assertSucceeds(uploadAvatar(activation, hslOrgId, hslProfileId));
  await assertSucceeds(uploadAvatar(legacy, "org-1", sharedAccountUid));
  await assertSucceeds(updateDoc(doc(hslDb, "users/" + hslProfileId), {displayName: "Recovered"}));
  await assertFails(updateDoc(doc(legacyDb, "users/" + sharedAccountUid), {accountDeletionLockedUntil: lockedUntil}));
});

test("direct legacy invite signup respects an existing private deletion lease", async () => {
  const uid = "deleting-invitee";
  const email = "deleting-invitee@example.com";
  const future = Timestamp.fromMillis(Date.now() + 3600000);
  const past = Timestamp.fromMillis(Date.now() - 3600000);
  const operationPath = "_portalAccountOperations/" + uid;
  await seedFirestore([
    ["organizations/org-1/invitations/jphl", {
      orgId: "org-1", role: "staff", email,
      leagueIds: [], hubIds: [], teamIds: [], status: "pending", token: "legacy-token", expiresAt: future,
    }],
    [operationPath, {lockUntil: future}],
  ]);

  const ctx = testEnv.authenticatedContext(uid, {email}).firestore();
  const profile = user({id: uid, email, acceptedInvitationId: "jphl"});
  await assertFails(getDoc(doc(ctx, operationPath)));
  await assertFails(setDoc(doc(ctx, "users/" + uid), profile));
  await seedFirestore([[operationPath, {credentialDeletionPending: past}]]);
  await assertFails(setDoc(doc(ctx, "users/" + uid), profile));
  await assertFails(setDoc(doc(ctx, operationPath), {lockUntil: past}));
  const unauthenticated = testEnv.unauthenticatedContext().firestore();
  await assertFails(setDoc(doc(unauthenticated, operationPath), {credentialDeletionPending: past}));
  await seedFirestore([[operationPath, {lockUntil: past}]]);
  await assertFails(setDoc(doc(ctx, "users/" + uid), {...profile, accountDeletionLockedUntil: future}));
  await assertSucceeds(setDoc(doc(ctx, "users/" + uid), profile));
});
