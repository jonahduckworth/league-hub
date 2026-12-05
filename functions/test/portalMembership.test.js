const assert = require("node:assert/strict");
const {test} = require("node:test");
const {credentialTimeForPortalSession, isCurrentPortalCredential} = require("../lib/portalMembership");

test("opening a scoped session cannot renew the time of the password authentication", () => {
  const initial = 1795896000;
  const refreshed = initial + 3600;
  assert.equal(credentialTimeForPortalSession({
    auth_time: initial, firebase: {sign_in_provider: "password"},
  }), initial);
  const scope = {portalOrgId: "silent-ice-hsl", portalProfileId: "portal-example"};
  assert.equal(credentialTimeForPortalSession({
    ...scope, auth_time: refreshed, portalCredentialAuthTime: initial,
    firebase: {sign_in_provider: "custom"},
  }), initial);
  assert.equal(credentialTimeForPortalSession({
    ...scope, auth_time: refreshed, firebase: {sign_in_provider: "custom"},
  }), 0);
  assert.equal(credentialTimeForPortalSession({
    auth_time: refreshed, firebase: {sign_in_provider: "custom"},
  }), 0);
});

test("a revoked credential cannot open a new portal session", () => {
  const initial = 1795896000;
  const validAfter = new Date((initial + 60) * 1000).toUTCString();
  assert.equal(isCurrentPortalCredential({auth_time: initial, firebase: {sign_in_provider: "password"}}, validAfter), false);
  assert.equal(isCurrentPortalCredential({
    auth_time: initial + 120, portalOrgId: "silent-ice-hsl", portalProfileId: "portal-example",
    portalCredentialAuthTime: initial, firebase: {sign_in_provider: "custom"},
  }, validAfter), false);
  assert.equal(isCurrentPortalCredential({
    auth_time: initial + 120, firebase: {sign_in_provider: "password"},
  }, validAfter), true);
});
