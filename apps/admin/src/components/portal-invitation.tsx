"use client";

import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithCustomToken, signOut, type User as FirebaseUser } from "firebase/auth";
import { doc, getDocFromServer } from "firebase/firestore";
import Image from "next/image";
import { useState, type FormEvent } from "react";
import { formatAdminActionError } from "@/lib/action-errors";
import { callAdmin } from "@/lib/callables";
import { auth, db } from "@/lib/firebase";
import { portalSessionToken, scopedPortalProfileId, type AuthOperationQueue } from "@/lib/portal-auth";
import { isBrandedPortalOrgId, type PortalConfig } from "@/lib/portal-brand";
import { Button, Card, Field, Input } from "./ui";

type InviteLookup = {
  email: string;
  orgId: string;
  invitationId: string;
  token: string;
};

type CredentialMode = "existing" | "new";
const invitationToken = /^[a-f0-9]{32}$/;
const documentId = /^[A-Za-z0-9_-]{1,128}$/;

export function PortalInvitation({ portal, identity, runAuthOperation, onBack }: {
  portal: PortalConfig;
  identity: FirebaseUser | null;
  runAuthOperation: AuthOperationQueue;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [invitation, setInvitation] = useState<InviteLookup | null>(null);
  const [credentialMode, setCredentialMode] = useState<CredentialMode>("existing");
  const [displayName, setDisplayName] = useState("");
  const [requiresDisplayName, setRequiresDisplayName] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState("");
  const fixedOrgId = portal.kind === "league" ? portal.orgId : undefined;
  const identityEmail = identity?.email?.trim().toLowerCase() ?? "";

  async function checkCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = code.trim().toLowerCase();
    if (!db || !invitationToken.test(token)) {
      setError("Enter the invitation code from your email.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const snapshot = await getDocFromServer(doc(db, "invitationLookups", token));
      const data = snapshot.data();
      if (!data || data.status !== "pending" || data.token !== token ||
          typeof data.email !== "string" || !data.email.trim() ||
          typeof data.orgId !== "string" || !documentId.test(data.orgId) ||
          typeof data.invitationId !== "string" || !documentId.test(data.invitationId)) {
        setError("This invitation is unavailable. Request a new code from your league.");
        return;
      }
      if (fixedOrgId ? data.orgId !== fixedOrgId : isBrandedPortalOrgId(data.orgId)) {
        setError("Open your league’s portal and enter the code there.");
        return;
      }
      setInvitation({
        token,
        email: data.email.trim().toLowerCase(),
        orgId: data.orgId,
        invitationId: data.invitationId
      });
    } catch {
      setError("This invitation could not be verified. Check the code or contact your league.");
    } finally {
      setBusy(false);
    }
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clientAuth = auth;
    if (!clientAuth || !invitation || busy) return;
    setBusy(true);
    setError("");
    try {
      await runAuthOperation(async () => {
        let account = clientAuth.currentUser;
        if (!account) {
          if (fixedOrgId && credentialMode === "new") {
            await callAdmin("ensurePortalAccountSignup", {orgId: fixedOrgId});
            account = (await createUserWithEmailAndPassword(clientAuth, invitation.email, password)).user;
          } else {
            account = (await signInWithEmailAndPassword(clientAuth, invitation.email, password)).user;
          }
        }
        if (account.email?.trim().toLowerCase() !== invitation.email) {
          throw new Error("Sign in using the email address on the invitation.");
        }
        const result = await callAdmin<{ customToken?: unknown }>("acceptPortalMembership", {
          orgId: invitation.orgId,
          invitationId: invitation.invitationId,
          token: invitation.token,
          displayName: displayName.trim()
        });
        if (clientAuth.currentUser !== account) throw new Error("Your session changed. Open the invitation again.");
        if (fixedOrgId) {
          const credential = await signInWithCustomToken(clientAuth, portalSessionToken(result));
          const { claims } = await credential.user.getIdTokenResult();
          if (credential.user.uid !== account.uid || !scopedPortalProfileId(claims, fixedOrgId)) {
            if (clientAuth.currentUser === credential.user) await signOut(clientAuth);
            throw new Error("The returned session could not open this league.");
          }
        }
      });
      setPassword("");
      setCode("");
      setInvitation(null);
      setAccepted(true);
    } catch (caught) {
      const failure = caught as { code?: unknown; details?: { reason?: unknown } } | null;
      if (failure?.details?.reason === "display-name-required") setRequiresDisplayName(true);
      setError(failure?.code === "auth/email-already-in-use"
        ? "An account already uses this email address. Choose Sign in to use that account."
        : formatAdminActionError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount() {
    if (!auth || busy) return;
    const clientAuth = auth;
    setBusy(true);
    setError("");
    try {
      await runAuthOperation(() => signOut(clientAuth));
      setCredentialMode("existing");
      setPassword("");
    } catch (caught) {
      setError(formatAdminActionError(caught));
    } finally {
      setBusy(false);
    }
  }

  const wrongAccount = Boolean(invitation && identity && identityEmail !== invitation.email);

  return (
    <main className="grid min-h-screen place-items-center bg-hero-glow px-4 py-8">
      <Card className="w-full max-w-lg p-6 shadow-lift sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <Image src={portal.brand.icon} width={44} height={44} alt="" className="rounded-xl" />
          <p className="font-extrabold text-ink">{portal.brand.name}</p>
        </div>
        <h1 className="text-2xl font-extrabold tracking-tight text-ink">{accepted ? "Invitation accepted" : "Accept your invitation"}</h1>
        {accepted ? (
          <div className="mt-4 grid gap-5">
            <p className="text-sm leading-6 text-muted">Your account now has access to the league. Keep using the same email and password for your other leagues.</p>
            <Button onClick={onBack}>Back to the portal</Button>
          </div>
        ) : (
          <>
            {!invitation ? (
              <form className="mt-4 grid gap-4" onSubmit={checkCode}>
                <p className="text-sm leading-6 text-muted">Enter the invitation code from your league email.</p>
                <Field label="Invitation code">
                  <Input value={code} onChange={(event) => setCode(event.target.value)} maxLength={64} autoComplete="off" required disabled={busy} />
                </Field>
                <Button type="submit" disabled={busy}>{busy ? "Checking invitation…" : "Continue"}</Button>
              </form>
            ) : (
              <form className="mt-4 grid gap-4" onSubmit={accept}>
                <p className="text-sm leading-6 text-muted">Invitation for <strong className="text-ink">{invitation.email}</strong></p>
                {wrongAccount ? (
                  <>
                    <p className="text-sm leading-6 text-coral">You’re signed in with a different email address.</p>
                    <Button variant="secondary" type="button" disabled={busy} onClick={switchAccount}>Switch account</Button>
                  </>
                ) : (
                  <>
                    {!identity && (
                      <>
                        {fixedOrgId ? (
                          <div className="grid grid-cols-2 gap-2" aria-label="Account options" role="group">
                            <Button variant={credentialMode === "existing" ? "primary" : "secondary"} type="button" disabled={busy} aria-pressed={credentialMode === "existing"} onClick={() => setCredentialMode("existing")}>Sign in</Button>
                            <Button variant={credentialMode === "new" ? "primary" : "secondary"} type="button" disabled={busy} aria-pressed={credentialMode === "new"} onClick={() => setCredentialMode("new")}>Create account</Button>
                          </div>
                        ) : (
                          <p className="text-sm leading-6 text-muted">Sign in with your existing League Hub account. For your first league, use Accept Invitation in the League Hub app.</p>
                        )}
                        <Field label="Email address">
                          <Input type="email" autoComplete="username" readOnly value={invitation.email} />
                        </Field>
                        <Field label="Password">
                          <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={credentialMode === "new" ? "new-password" : "current-password"} minLength={credentialMode === "new" ? 6 : undefined} disabled={busy} required />
                        </Field>
                      </>
                    )}
                    {(requiresDisplayName || ((!identity || !identity.displayName) && credentialMode === "new")) && (
                      <Field label="Display name">
                        <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={120} required disabled={busy} />
                      </Field>
                    )}
                    <Button type="submit" disabled={busy}>{busy ? "Accepting invitation…" : "Accept invitation"}</Button>
                  </>
                )}
              </form>
            )}
            {error && <p role="alert" className="mt-4 break-words text-sm font-semibold text-coral">{error}</p>}
            <Button variant="ghost" className="mt-4" disabled={busy} onClick={onBack}>Back to the portal</Button>
          </>
        )}
      </Card>
    </main>
  );
}
