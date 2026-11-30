import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as unknown },
  call: vi.fn(),
  createPassword: vi.fn(),
  getDoc: vi.fn(),
  getDocFromServer: vi.fn(),
  observeAuth: vi.fn(),
  observeToken: vi.fn(),
  signInCustom: vi.fn(),
  signInPassword: vi.fn(),
  signOut: vi.fn(),
  useAdminData: vi.fn()
}));

vi.mock("@/lib/firebase", () => ({
  auth: mocks.auth,
  db: {},
  demoMode: false,
  firebaseProjectId: "league-hub-test",
  hasFirebaseConfig: () => true,
  storage: null
}));
vi.mock("@/lib/callables", () => ({ callAdmin: mocks.call }));
vi.mock("@/lib/firestore", () => ({
  sendChatRoomMessage: vi.fn(),
  useAdminData: mocks.useAdminData,
  useChatRoomMessages: vi.fn()
}));
vi.mock("firebase/auth", () => ({
  onAuthStateChanged: mocks.observeAuth,
  onIdTokenChanged: mocks.observeToken,
  signInWithCustomToken: mocks.signInCustom,
  createUserWithEmailAndPassword: mocks.createPassword,
  signInWithEmailAndPassword: mocks.signInPassword,
  signOut: mocks.signOut
}));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: (_database: unknown, ...segments: string[]) => segments.join("/"),
  getDoc: mocks.getDoc,
  getDocFromServer: mocks.getDocFromServer
}));

import { AdminApp } from "../admin-app";
import { demoData, demoUser } from "@/lib/demo-data";
import { resolvePortalConfig } from "@/lib/portal-brand";
import type { AppUser } from "@/lib/types";

const email = "member@example.com";
const code = "aabbccddeeff00112233445566778899";
const orgId = "silent-ice-hsl";
const hsl = resolvePortalConfig("hsl", orgId);
const scopeProfileId = "portal-hsl-profile";
const canonicalUid = "same-auth-uid";
type Account = ReturnType<typeof account>;
let nextTokenEvent: ((user: Account | null) => void) | undefined;

function account(claims: Record<string, unknown> = {}) {
  return { uid: canonicalUid, email, displayName: null, getIdTokenResult: vi.fn().mockResolvedValue({ claims }) };
}

function notify(user: Account | null) {
  mocks.auth.currentUser = user;
  nextTokenEvent?.(user);
}

function profile(fields: Partial<AppUser>) {
  return { ...demoUser, role: "superAdmin" as const, orgId, ...fields };
}

function snapshot(path: string, data?: object) {
  return { id: path.split("/").at(-1), data: () => data, exists: () => data !== undefined };
}

function openInvitation() {
  window.history.replaceState(null, "", "/#accept-invite");
}

async function enterCode() {
  fireEvent.change(await screen.findByLabelText("Invitation code"), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  return screen.findByRole("button", { name: "Accept invitation" });
}

describe("one account across admin portal scopes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.history.replaceState(null, "", "/");
    nextTokenEvent = undefined;
    mocks.auth.currentUser = null;

    mocks.observeToken.mockImplementation((_auth, next) => {
      nextTokenEvent = next;
      next(mocks.auth.currentUser);
      return () => { if (nextTokenEvent === next) nextTokenEvent = undefined; };
    });
    mocks.observeAuth.mockImplementation((_auth, next) => {
      next(mocks.auth.currentUser);
      return () => undefined;
    });
    mocks.getDoc.mockImplementation((path: string) => Promise.resolve(snapshot(path)));
    mocks.getDocFromServer.mockImplementation((path: string) => Promise.resolve(
      path.startsWith("invitationLookups/") ? snapshot(path, {
        email, orgId, token: code, invitationId: "invite-1", status: "pending"
      }) : snapshot(path, profile({ id: scopeProfileId, portalIdentityUid: canonicalUid }))
    ));
    mocks.useAdminData.mockImplementation(() => ({
      data: demoData, selectedOrgId: orgId, loading: false, reloadStructure: vi.fn()
    }));
    mocks.call.mockResolvedValue({ customToken: "opaque-backend-token" });
    mocks.signInCustom.mockImplementation(async () => {
      const user = account({ portalOrgId: orgId, portalProfileId: scopeProfileId });
      notify(user);
      return { user };
    });
    mocks.signOut.mockImplementation(async () => notify(null));
  });

  afterEach(() => cleanup());

  it("restores a matching scoped token without a duplicate exchange", async () => {
    mocks.auth.currentUser = account({ portalOrgId: orgId, portalProfileId: scopeProfileId });
    render(<AdminApp portal={hsl} />);

    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
    expect(mocks.getDocFromServer).toHaveBeenCalledWith(`users/${scopeProfileId}`);
    expect(mocks.useAdminData).toHaveBeenCalledWith(
      expect.objectContaining({ id: scopeProfileId, portalIdentityUid: canonicalUid }),
      { orgId, brandId: "hsl" }
    );
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.getDoc).not.toHaveBeenCalled();
  });

  it("exchanges an ordinary email session once for a scoped token with the same UID", async () => {
    mocks.signInPassword.mockImplementation(async () => {
      const user = account();
      notify(user);
      return { user };
    });
    render(<AdminApp portal={hsl} />);
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: email } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "existing-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith("openPortalSession", { orgId });
    expect(mocks.signInCustom).toHaveBeenCalledExactlyOnceWith(mocks.auth, "opaque-backend-token");
    expect(mocks.auth.currentUser).toMatchObject({ uid: canonicalUid });
  });

  it("does not publish a previous same-UID session after its token changes", async () => {
    let finishOld!: (value: ReturnType<typeof snapshot>) => void;
    mocks.getDocFromServer.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    mocks.call.mockRejectedValue(new Error("No membership"));
    mocks.auth.currentUser = account({ portalOrgId: orgId, portalProfileId: scopeProfileId });
    render(<AdminApp portal={hsl} />);
    await waitFor(() => expect(mocks.getDocFromServer).toHaveBeenCalled());

    act(() => notify(account({ portalOrgId: "silent-ice-fsl", portalProfileId: "other-profile" })));
    act(() => finishOld(snapshot(`users/${scopeProfileId}`, profile({ portalIdentityUid: canonicalUid }))));
    expect(await screen.findByRole("heading", { name: "Portal access unavailable" })).toBeTruthy();
    expect(mocks.useAdminData.mock.calls.every(([user]) => user === null)).toBe(true);
  });

  it("stops after an invalid returned token and keeps portal data closed", async () => {
    mocks.auth.currentUser = account();
    mocks.signInCustom.mockImplementation(async () => {
      const user = account();
      notify(user);
      return { user };
    });
    render(<AdminApp portal={hsl} />);

    expect(await screen.findByRole("heading", { name: "Portal access unavailable" })).toBeTruthy();
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith("openPortalSession", { orgId });
    expect(mocks.useAdminData.mock.calls.every(([user]) => user === null)).toBe(true);
  });

  it("keeps the existing owner profile usable within a branded portal's fixed organization", async () => {
    mocks.auth.currentUser = account();
    mocks.getDoc.mockResolvedValue(snapshot(`users/${canonicalUid}`, profile({
      id: canonicalUid, role: "platformOwner", orgId: "existing-jphl"
    })));
    render(<AdminApp portal={hsl} />);

    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeTruthy();
    expect(mocks.call).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Organization" })).toBeNull();
  });

  it("redeems a branded invitation for an already signed-in account without making another account", async () => {
    openInvitation();
    mocks.auth.currentUser = account();
    render(<AdminApp portal={hsl} />);
    fireEvent.click(await enterCode());

    expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeTruthy();
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith("acceptPortalMembership", {
      orgId, invitationId: "invite-1", token: code, displayName: ""
    });
    expect(mocks.createPassword).not.toHaveBeenCalled();
    expect(mocks.auth.currentUser).toMatchObject({ uid: canonicalUid });
  });

  it("validates an invite before creating a first account and exchanges the token for that UID", async () => {
    openInvitation();
    mocks.createPassword.mockImplementation(async () => {
      const user = account();
      notify(user);
      return { user };
    });
    render(<AdminApp portal={hsl} />);
    await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "new-password" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "League Member" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

    expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeTruthy();
    expect(mocks.createPassword).toHaveBeenCalledExactlyOnceWith(mocks.auth, email, "new-password");
    expect(mocks.call).toHaveBeenNthCalledWith(1, "ensurePortalAccountSignup", {orgId});
    expect(mocks.call).toHaveBeenNthCalledWith(2, "acceptPortalMembership", {
      orgId, invitationId: "invite-1", token: code, displayName: "League Member"
    });
  });

  it("leaves the email available when shared signup is disabled", async () => {
    openInvitation();
    mocks.call.mockRejectedValue(new Error("Shared portal accounts are not enabled."));
    render(<AdminApp portal={hsl} />);
    await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "new-password" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "League Member" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Shared portal accounts are not enabled.");
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith("ensurePortalAccountSignup", {orgId});
    expect(mocks.createPassword).not.toHaveBeenCalled();
  });

  it("lets an existing identity supply a missing profile name and reuse its original account", async () => {
    openInvitation();
    mocks.auth.currentUser = account();
    mocks.call.mockRejectedValueOnce(Object.assign(new Error("Enter a name with at most 120 characters."), {
      details: {reason: "display-name-required"},
    }));
    render(<AdminApp portal={hsl} />);
    fireEvent.click(await enterCode());
    fireEvent.change(await screen.findByLabelText("Display name"), { target: { value: "Returning Member" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

    expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeTruthy();
    expect(mocks.call).toHaveBeenNthCalledWith(2, "acceptPortalMembership", {
      orgId, invitationId: "invite-1", token: code, displayName: "Returning Member"
    });
    expect(mocks.createPassword).not.toHaveBeenCalled();
  });

  it("rejects another league's code before offering credentials or sending a callable request", async () => {
    openInvitation();
    mocks.getDocFromServer.mockResolvedValue(snapshot(`invitationLookups/${code}`, {
      email, orgId: "silent-ice-fsl", token: code, invitationId: "fsl-invite", status: "pending"
    }));
    render(<AdminApp portal={hsl} />);
    fireEvent.change(await screen.findByLabelText("Invitation code"), { target: { value: code } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Open your league’s portal");
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(mocks.call).not.toHaveBeenCalled();
    expect(mocks.createPassword).not.toHaveBeenCalled();
  });

  it("redeems a legacy JPHL invitation from central admin without using a scoped token", async () => {
    openInvitation();
    mocks.auth.currentUser = account();
    mocks.getDocFromServer.mockResolvedValue(snapshot(`invitationLookups/${code}`, {
      email, orgId: "existing-jphl", token: code, invitationId: "legacy-invite", status: "pending"
    }));
    mocks.call.mockResolvedValue({});
    render(<AdminApp portal={resolvePortalConfig()} />);
    fireEvent.click(await enterCode());

    expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeTruthy();
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith("acceptPortalMembership", {
      orgId: "existing-jphl", invitationId: "legacy-invite", token: code, displayName: ""
    });
    expect(mocks.signInCustom).not.toHaveBeenCalled();
    expect(mocks.observeToken).not.toHaveBeenCalled();
  });
});
