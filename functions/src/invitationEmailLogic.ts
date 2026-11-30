import {createHash} from "crypto";
import {portalEmailBrand} from "./notifications/portalEmailBrand";

export type InvitationEmailInput = {
  orgId?: string;
  sharedAccountsEnabled?: boolean;
  recipientName?: string | null;
  organizationName: string;
  role: string;
  token: string;
  expiresAt?: Date;
};

export type InvitationEmail = {
  subject: string;
  text: string;
  html: string;
};

export type InvitationDeliveryFailure = {
  retryable: boolean;
  deliveryStatus: "retrying" | "failed";
  code: string;
};

export const invitationLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const invitationProfileTitleMaxLength = 120;

export function invitationExpiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + invitationLifetimeMs);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function roleLabel(role: string): string {
  switch (role) {
  case "superAdmin":
    return "Admin";
  case "managerAdmin":
    return "Manager";
  case "staff":
    return "Staff";
  default:
    return "Member";
  }
}

export function normalizeInvitationRecipient(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function normalizeInvitationProfileTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.trim();
  if (title.length === 0 || title.length > invitationProfileTitleMaxLength) {
    return null;
  }
  return title;
}

export function invitationProfileTitleForUser(
  invitationTitle: unknown,
  existingUserTitle: unknown,
): string | null {
  if (typeof existingUserTitle === "string" && existingUserTitle.trim().length > 0) {
    return null;
  }
  return normalizeInvitationProfileTitle(invitationTitle);
}

export function shouldNotifyInvitationAdmins(suppressAdminNotification: unknown): boolean {
  return suppressAdminNotification !== true;
}

export function normalizeInvitationToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim().toLowerCase();
  return /^[a-f0-9]{32}$/.test(token) ? token : null;
}

export function invitationIdempotencyKey(
  orgId: string,
  invitationId: string,
): string {
  const digest = createHash("sha256")
    .update(`${orgId}:${invitationId}`)
    .digest("hex")
    .slice(0, 40);
  return `league-hub-invite-${digest}`;
}

export function buildInvitationEmail(input: InvitationEmailInput): InvitationEmail {
  const organizationName = input.organizationName.trim() || "your organization";
  const recipientName = input.recipientName?.trim();
  const greeting = recipientName ? `Hi ${recipientName},` : "Hi,";
  const assignedRole = roleLabel(input.role);
  const expiryDate = input.expiresAt && !Number.isNaN(input.expiresAt.getTime())
    ? new Intl.DateTimeFormat("en-CA", {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(input.expiresAt)
    : null;
  const expiryText = expiryDate
    ? `This invitation expires on ${expiryDate} (UTC), seven days after it was created.`
    : "This invitation expires seven days after it was created.";
  const brand = portalEmailBrand(input.orgId);
  const productName = brand?.name ?? "League Hub";
  const portalUrl = brand ? `${brand.origin}/#accept-invite` : undefined;
  const centralInvitationUrl = !brand && input.sharedAccountsEnabled ? "https://admin.leaguehub.ca/#accept-invite" : undefined;
  const existingAccountText = centralInvitationUrl
    ? `If you already use League Hub, HSL Portal, or FSL Portal, sign in at ${centralInvitationUrl} and enter the same code.`
    : undefined;
  const instructions = portalUrl
    ? [
      `Open the invitation page: ${portalUrl}`,
      "Enter the invitation code above.",
      "Sign in to your existing League Hub account, or create an account if this is your first invitation.",
    ]
    : [
      "Open the League Hub app.",
      "On the sign-in screen, choose Accept Invitation.",
      "Enter the invitation code above and create your account.",
    ];
  const subject = `You're invited to join ${organizationName} on ${productName}`;
  const text = [
    greeting,
    "",
    `You've been invited to join ${organizationName} as ${assignedRole}.`,
    "",
    `Your invitation code is: ${input.token}`,
    "",
    "To join:",
    ...instructions.map((instruction, index) => `${index + 1}. ${instruction}`),
    ...(brand ? ["", `You can also accept the invitation in ${productName} if you already have it installed.`] : []),
    ...(existingAccountText ? ["", existingAccountText] : []),
    "",
    `${expiryText} If you were not expecting it, you can ignore this email.`,
    "",
    productName,
  ].join("\n");

  const safeGreeting = escapeHtml(greeting);
  const safeOrganization = escapeHtml(organizationName);
  const safeRole = escapeHtml(assignedRole);
  const safeToken = escapeHtml(input.token);
  const safeExpiry = escapeHtml(expiryText);
  const safeProduct = escapeHtml(productName);
  const highlight = brand?.highlight ?? "#64e0dc";
  const steps = portalUrl
    ? `<li><a href="${escapeHtml(portalUrl)}" style="color:${brand?.button}">Open the invitation page</a>.</li><li>${escapeHtml(instructions[1])}</li><li>${escapeHtml(instructions[2])}</li>`
    : "<li>Open the League Hub app.</li><li>On the sign-in screen, choose <strong>Accept Invitation</strong>.</li><li>Enter the invitation code above and create your account.</li>";
  const installedApp = brand
    ? `<p style="margin:20px 0 0;line-height:1.6">You can also accept the invitation in ${safeProduct} if you already have it installed.</p>`
    : centralInvitationUrl
      ? `<p style="margin:20px 0 0;line-height:1.6">If you already use League Hub, HSL Portal, or FSL Portal, <a href="${escapeHtml(centralInvitationUrl)}">sign in to accept the invitation</a> and enter the same code.</p>`
      : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f2f6fa;font-family:Arial,sans-serif;color:#061a33"><main style="max-width:620px;margin:32px auto;background:#fff;border:1px solid #d9e5f1;border-radius:20px;overflow:hidden"><div style="background:#06182c;padding:24px 28px;color:#fff"><p style="margin:0;font-size:13px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:${highlight}">${safeProduct}</p><h1 style="margin:10px 0 0;font-size:25px;line-height:1.25">You're invited</h1></div><div style="padding:28px"><p style="margin:0 0 16px">${safeGreeting}</p><p style="margin:0 0 20px;line-height:1.6">You've been invited to join <strong>${safeOrganization}</strong> as <strong>${safeRole}</strong>.</p><div style="margin:22px 0;padding:18px;border-radius:14px;background:#eafafa;border:1px solid #bcebea"><p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#087e91">Invitation code</p><p style="margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:22px;font-weight:800;letter-spacing:.04em;word-break:break-all">${safeToken}</p></div><h2 style="margin:24px 0 10px;font-size:18px">How to join</h2><ol style="margin:0;padding-left:22px;line-height:1.8">${steps}</ol>${installedApp}<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#59708e">${safeExpiry} If you were not expecting it, you can ignore this email.</p></div></main></body></html>`;

  return {subject, text, html};
}

function resendErrorName(responseBody: string): string | null {
  try {
    const parsed = JSON.parse(responseBody) as {name?: unknown};
    if (typeof parsed.name !== "string") return null;
    const name = parsed.name.trim().toLowerCase();
    return /^[a-z0-9_]{1,64}$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

export function classifyInvitationDeliveryFailure(
  status: number | null,
  responseBody = "",
): InvitationDeliveryFailure {
  if (status === null) {
    return {
      retryable: true,
      deliveryStatus: "retrying",
      code: "network_error",
    };
  }

  const providerCode = resendErrorName(responseBody);
  const retryable = status === 429 || status >= 500 ||
    (status === 409 && providerCode === "concurrent_idempotent_requests");
  return {
    retryable,
    deliveryStatus: retryable ? "retrying" : "failed",
    code: providerCode ?? `http_${status}`,
  };
}
