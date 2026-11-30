const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const {
  buildInvitationEmail,
  classifyInvitationDeliveryFailure,
  invitationExpiresAt,
  invitationIdempotencyKey,
  invitationProfileTitleForUser,
  invitationProfileTitleMaxLength,
  normalizeInvitationProfileTitle,
  normalizeInvitationRecipient,
  normalizeInvitationToken,
  shouldNotifyInvitationAdmins,
} = require("../lib/invitationEmailLogic");

test("normalizes valid invitation recipients and rejects malformed addresses", () => {
  assert.equal(normalizeInvitationRecipient("  Coach@Example.COM "), "coach@example.com");
  assert.equal(normalizeInvitationRecipient("coach"), null);
  assert.equal(normalizeInvitationRecipient("coach @example.com"), null);
  assert.equal(normalizeInvitationRecipient(null), null);
});

test("normalizes bounded invitation profile titles", () => {
  assert.equal(
    normalizeInvitationProfileTitle("  Director of Officiating  "),
    "Director of Officiating",
  );
  assert.equal(normalizeInvitationProfileTitle("   "), null);
  assert.equal(normalizeInvitationProfileTitle(null), null);
  assert.equal(
    normalizeInvitationProfileTitle("x".repeat(invitationProfileTitleMaxLength + 1)),
    null,
  );
});

test("only fills a blank user title from an invitation", () => {
  assert.equal(invitationProfileTitleForUser(" Head Coach ", undefined), "Head Coach");
  assert.equal(invitationProfileTitleForUser("Head Coach", ""), "Head Coach");
  assert.equal(invitationProfileTitleForUser("Head Coach", "General Manager"), null);
  assert.equal(invitationProfileTitleForUser("", undefined), null);
});

test("accepts only canonical invitation tokens", () => {
  assert.equal(normalizeInvitationToken(" AABBCCDDEEFF00112233445566778899 "), "aabbccddeeff00112233445566778899");
  assert.equal(normalizeInvitationToken("too-short"), null);
  assert.equal(normalizeInvitationToken("zzbbccddeeff00112233445566778899"), null);
});

test("builds a complete escaped invitation email with acceptance steps", () => {
  const createdAt = new Date("2026-08-12T12:00:00.000Z");
  const email = buildInvitationEmail({
    orgId: "jphl",
    recipientName: "Chris <Coach>",
    organizationName: "JPHL & Partners",
    invitedByName: "Jonah <Owner>",
    role: "managerAdmin",
    token: "abc123<unsafe>",
    expiresAt: invitationExpiresAt(createdAt),
  });

  assert.equal(email.subject, "You're invited to join JPHL & Partners on League Hub");
  assert.match(email.text, /join JPHL & Partners as Manager/);
  assert.doesNotMatch(email.text, /Jonah|administrator invited you/);
  assert.match(email.text, /abc123<unsafe>/);
  assert.match(email.text, /choose Accept Invitation/);
  assert.match(email.text, /expires on August 19, 2026 \(UTC\)/);
  assert.doesNotMatch(email.html, /Chris <Coach>/);
  assert.match(email.html, /Chris &lt;Coach&gt;/);
  assert.match(email.html, /JPHL &amp; Partners/);
  assert.doesNotMatch(email.html, /Jonah|invited by/);
  assert.match(email.html, /abc123&lt;unsafe&gt;/);
  // Fingerprint the full subject, text and HTML from the original template.
  assert.equal(
    createHash("sha256").update(JSON.stringify(email)).digest("hex"),
    "c1cb70cc059c8d9300246c2bc82f997017a2125eb6bb60aa55a8dd487fc4e2c3",
  );
});

test("gives all HSL and FSL invitees their own web acceptance link without putting the code in the URL", () => {
  const input = {
    organizationName: "Invited league",
    role: "managerAdmin",
    token: "aabbccddeeff00112233445566778899",
  };

  for (const [slug, name] of [["hsl", "HSL Portal"], ["fsl", "FSL Portal"]]) {
    const url = `https://${slug}.leaguehub.ca/#accept-invite`;
    const orgId = `silent-ice-${slug}`;
    const email = buildInvitationEmail({...input, orgId});

    assert.equal(email.subject, `You're invited to join Invited league on ${name}`);
    assert.ok(email.text.includes(`Your invitation code is: ${input.token}`));
    assert.ok(email.text.includes(`1. Open the invitation page: ${url}`));
    assert.ok(email.text.includes("Sign in to your existing League Hub account"));
    assert.ok(email.text.includes(`accept the invitation in ${name} if you already have it installed`));
    assert.ok(email.html.includes(`href="${url}"`));
    assert.doesNotMatch(email.html, /href="[^"]*aabbccdd/);

    const staff = buildInvitationEmail({...input, orgId, role: "staff"});
    assert.ok(staff.subject.endsWith(name));
    assert.ok(staff.text.includes(url));
    assert.ok(staff.html.includes(url));
  }

  const similarlyNamed = buildInvitationEmail({...input, orgId: "silent-ice-hsl-copy"});
  assert.ok(similarlyNamed.subject.endsWith("League Hub"));
  assert.doesNotMatch(similarlyNamed.html, /hsl\.leaguehub\.ca|fsl\.leaguehub\.ca/);
});

test("preserves JPHL app onboarding and adds its existing-account link when enabled", () => {
  const email = buildInvitationEmail({
    orgId: "jphl",
    organizationName: "JPHL",
    role: "staff",
    token: "aabbccddeeff00112233445566778899",
    sharedAccountsEnabled: true,
  });
  assert.match(email.text, /Open the League Hub app/);
  assert.match(email.text, /https:\/\/admin\.leaguehub\.ca\/#accept-invite/);
  assert.match(email.html, /href="https:\/\/admin\.leaguehub\.ca\/#accept-invite"/);
});

test("suppresses only explicitly opted-out bulk invitation admin alerts", () => {
  assert.equal(shouldNotifyInvitationAdmins(true), false);
  assert.equal(shouldNotifyInvitationAdmins(false), true);
  assert.equal(shouldNotifyInvitationAdmins(undefined), true);
  assert.equal(shouldNotifyInvitationAdmins("true"), true);
});

test("derives the authoritative invitation expiry exactly seven days later", () => {
  assert.equal(
    invitationExpiresAt(new Date("2026-08-12T12:00:00.000Z")).toISOString(),
    "2026-08-19T12:00:00.000Z",
  );
});

test("uses a stable bounded idempotency key per invitation", () => {
  const first = invitationIdempotencyKey("org-1", "invite-1");
  assert.equal(first, invitationIdempotencyKey("org-1", "invite-1"));
  assert.notEqual(first, invitationIdempotencyKey("org-1", "invite-2"));
  assert.match(first, /^league-hub-invite-[a-f0-9]{40}$/);
});

test("classifies permanent Resend request failures without retrying", () => {
  for (const [status, name] of [
    [400, "validation_error"],
    [401, "missing_api_key"],
    [403, "invalid_api_key"],
    [422, "invalid_from_address"],
    [451, "security_error"],
  ]) {
    assert.deepEqual(
      classifyInvitationDeliveryFailure(status, JSON.stringify({name})),
      {retryable: false, deliveryStatus: "failed", code: name},
    );
  }
});

test("classifies rate limits, provider outages, and network errors for retry", () => {
  assert.deepEqual(classifyInvitationDeliveryFailure(429, JSON.stringify({
    name: "rate_limit_exceeded",
  })), {
    retryable: true,
    deliveryStatus: "retrying",
    code: "rate_limit_exceeded",
  });
  assert.deepEqual(classifyInvitationDeliveryFailure(503, "unavailable"), {
    retryable: true,
    deliveryStatus: "retrying",
    code: "http_503",
  });
  assert.deepEqual(classifyInvitationDeliveryFailure(null), {
    retryable: true,
    deliveryStatus: "retrying",
    code: "network_error",
  });
});

test("retries only the concurrent idempotency conflict", () => {
  assert.deepEqual(classifyInvitationDeliveryFailure(409, JSON.stringify({
    name: "concurrent_idempotent_requests",
  })), {
    retryable: true,
    deliveryStatus: "retrying",
    code: "concurrent_idempotent_requests",
  });
  assert.deepEqual(classifyInvitationDeliveryFailure(409, JSON.stringify({
    name: "invalid_idempotent_request",
  })), {
    retryable: false,
    deliveryStatus: "failed",
    code: "invalid_idempotent_request",
  });
});

test("stores a bounded fallback code instead of untrusted provider text", () => {
  const failure = classifyInvitationDeliveryFailure(
    400,
    JSON.stringify({name: "unsafe value", message: "secret details"}),
  );
  assert.deepEqual(failure, {
    retryable: false,
    deliveryStatus: "failed",
    code: "http_400",
  });
});
