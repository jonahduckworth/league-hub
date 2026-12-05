const assert = require("node:assert/strict");
const {generateKeyPairSync} = require("node:crypto");
const {test} = require("node:test");
const {initializeApp: initializeAdminApp, cert} = require("firebase-admin/app");
const {getAuth: getAdminAuth} = require("firebase-admin/auth");
const {initializeApp, deleteApp} = require("firebase/app");
const {
  connectAuthEmulator, createUserWithEmailAndPassword, getAuth, getIdTokenResult,
  signInWithCustomToken, signInWithEmailAndPassword,
} = require("firebase/auth");
const {portalProfileId} = require("../lib/portalActor");
const {credentialTimeForPortalSession, isCurrentPortalCredential} = require("../lib/portalMembership");

test("isolated app sessions keep two different portal claims on the same UID after refresh", async () => {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.match(host ?? "", /^(127\.0\.0\.1|localhost):\d+$/);
  const projectId = "demo-league-hub-shared-auth";
  const key = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: {type: "pkcs8", format: "pem"},
    publicKeyEncoding: {type: "spki", format: "pem"},
  });
  const adminApp = initializeAdminApp({
    projectId,
    credential: cert({projectId, clientEmail: `test@${projectId}.iam.gserviceaccount.com`, privateKey: key.privateKey}),
  }, "portal-token-issuer");
  const adminAuth = getAdminAuth(adminApp);
  const apps = ["legacy", "hsl", "fsl"].map((name) => initializeApp({projectId, apiKey: "emulator-only"}, name));
  try {
    const [legacy, hsl, fsl] = apps.map((app) => {
      const auth = getAuth(app);
      connectAuthEmulator(auth, `http://${host}`, {disableWarnings: true});
      return auth;
    });
    const email = "shared-login@example.com";
    const password = "temporary-emulator-pass-123";
    const {user} = await createUserWithEmailAndPassword(legacy, email, password);
    const uid = user.uid;
    const credentialTimes = new Map();
    for (const [auth, orgId] of [[hsl, "silent-ice-hsl"], [fsl, "silent-ice-fsl"]]) {
      const credentials = await signInWithEmailAndPassword(auth, email, password);
      assert.equal(credentials.user.uid, uid);
      const {claims} = await getIdTokenResult(credentials.user);
      const credentialTime = credentialTimeForPortalSession(claims);
      assert.ok(credentialTime > 0);
      assert.equal(isCurrentPortalCredential(claims, (await adminAuth.getUser(uid)).tokensValidAfterTime), true);
      credentialTimes.set(orgId, credentialTime);
      const profileId = portalProfileId(uid, orgId);
      const token = await adminAuth.createCustomToken(uid, {
        portalOrgId: orgId, portalProfileId: profileId, portalCredentialAuthTime: credentialTime,
      });
      assert.equal((await signInWithCustomToken(auth, token)).user.uid, uid);
    }
    for (const [auth, orgId] of [[hsl, "silent-ice-hsl"], [fsl, "silent-ice-fsl"]]) {
      const {claims} = await getIdTokenResult(auth.currentUser, true);
      assert.equal(claims.portalOrgId, orgId);
      assert.equal(claims.portalProfileId, portalProfileId(uid, orgId));
      assert.equal(credentialTimeForPortalSession(claims), credentialTimes.get(orgId));
    }
    const {claims} = await getIdTokenResult(legacy.currentUser, true);
    assert.equal(claims.portalOrgId, undefined);
    assert.equal(claims.portalProfileId, undefined);
    assert.equal(legacy.currentUser.uid, uid);
  } finally {
    await Promise.all(apps.map(deleteApp));
  }
});
