# HSL Portal and FSL Portal release

| Flavor | Firebase organization | iOS bundle ID | Android application ID | Web |
| --- | --- | --- | --- | --- |
| `leaguehub` | Existing organization from the signed-in profile | `ca.jdbuilds.leaguehub` | `com.leaguehub.league_hub` | `admin.leaguehub.ca` |
| `hsl` | `silent-ice-hsl` | `ca.jdbuilds.leaguehub.hsl` | `com.leaguehub.league_hub.hsl` | `hsl.leaguehub.ca` |
| `fsl` | `silent-ice-fsl` | `ca.jdbuilds.leaguehub.fsl` | `com.leaguehub.league_hub.fsl` | `fsl.leaguehub.ca` |

The two branded organizations, corresponding league records, mobile Firebase registrations, and separate Hosting sites are in `jdb-league-hub`. The existing League Hub app and JPHL importer keep their current identifiers and destinations. This release deploys the branded Hosting targets independently of the central admin and marketing targets. JPHL schedule migration is a separate release.

## Review and build handoff

1. Review the shared Flutter change, the [HSL store listing draft](../store_assets/hsl-portal/listing.md), and the [FSL store listing draft](../store_assets/fsl-portal/listing.md). The launcher art is derived from ImageGen prompts using the existing JPHL icon as a family reference. HSL uses graphite, silver, and a red maple leaf. FSL uses a crimson shield and puck motif. Review the artwork with the league before attaching it to the listings.
2. In the chosen publishing accounts, register the exact bundle IDs and create distinct App Store Connect and Play Console records. The iOS settings use Apple team `8TT87YYP54`, which is also the team in the existing League Hub app association. Set Push Notifications and Associated Domains for each new bundle and verify each Firebase iOS registration has a working APNs configuration. Keep upload and Play App Signing credentials scoped to the intended app. Confirm the listing owner and distribution before accepting the stores' policies or submitting. Use the same League Hub email and password whenever someone belongs to more than one league. Invite them to each league to assign its role and teams.
3. From the repository root, run `./scripts/setup-portal-firebase.sh hsl` and `./scripts/setup-portal-firebase.sh fsl` if native config files are absent. The script verifies each file against its package, exact Firebase app registration, and project. Keep the existing generated `lib/firebase_options.dart` for League Hub. CI copies its test fixture from `tool/ci`.
4. On approval to produce release binaries, use the matching organization define for each scheme. Use a separate first version and build number for each new listing. For iOS, provide `PORTAL_IOS_APP_STORE_ID` only after the matching numeric listing ID is known. The existing League Hub update lookup is reserved for the original flavor.

   ```sh
   flutter build ipa --flavor hsl --dart-define=PORTAL_ORG_ID=silent-ice-hsl --build-name=1.0.0 --build-number=1
   flutter build appbundle --flavor hsl --dart-define=PORTAL_ORG_ID=silent-ice-hsl --build-name=1.0.0 --build-number=1
   flutter build ipa --flavor fsl --dart-define=PORTAL_ORG_ID=silent-ice-fsl --build-name=1.0.0 --build-number=1
   flutter build appbundle --flavor fsl --dart-define=PORTAL_ORG_ID=silent-ice-fsl --build-name=1.0.0 --build-number=1
   ```

5. Get each **Play app signing** SHA-256 fingerprint after its Play record is configured. Run `PORTAL_PLAY_SIGNING_SHA256=<fingerprint> ./scripts/prepare-portal-hosting.sh hsl` or the corresponding FSL command. Deploy only the matching Hosting target and verify its live `/.well-known/assetlinks.json`. The script publishes the Apple app association and branded announcement fallback as well. Certificate values belong to the app signing key the device sees, which can differ from the upload key.
6. Use signed internal test installs to verify app identities, install and update behavior, invitations, login, push, links with both apps installed, and data isolation. Check the existing App Store and Play versions of League Hub with a JPHL account. Capture store screenshots from the actual signed builds with reviewer-safe data. Provide a dedicated invited reviewer account for each listing, actual support and privacy links, and platform disclosures before submission.

## Shared accounts

Each person has one Firebase Auth identity. The installed JPHL app continues to read the original profile. HSL/FSL sign in with the same email and password, then open a session bound to the role and teams assigned in that league. A league invite adds the scoped profile. It does not transfer a user's existing JPHL profile. Signing in on a second app or web origin may still be required.

The invite recipient can sign in and redeem the code at the branded portal. Keep `PORTAL_LEGACY_INVITATION_LINKS_ENABLED` false for the initial HSL/FSL pilot so JPHL invitation emails retain their existing flow. Enabling that separate setting adds the central portal link for members with an existing account. That form creates the legacy profile for the same Firebase UID. First-time JPHL users continue to create their account in the installed app.

The shared-account callables require `PORTAL_SHARED_ACCOUNTS_ENABLED`, which defaults to false. The Functions workflow reads that GitHub repository variable and writes it to the Firebase project environment on deployment. Before activation, deploy and verify the matching rules, account deletion, and tenant-aware callable authorization. The two callables that mint scoped tokens run as the dedicated `league-hub-portal-auth` service account. Its runtime needs Firebase Auth read access, Firestore access, and `iam.serviceAccounts.signBlob` on its own account. Verify both HSL/FSL portal org records and check for conflicting branded legacy profiles. Once the web clients and signed test apps are ready, set the flag to true and redeploy `ensurePortalAccountSignup`, `openPortalSession`, and `acceptPortalMembership` from `main`. To stop enrollment and token issuance, set the flag to false and redeploy the same three callables. Disable an affected scoped profile to revoke that league's access for already issued tokens.

Account deletion removes the league profiles in one Firestore transaction and records pending Auth cleanup. The `onAccountCredentialDeletionPending` trigger retries credential removal if the original request is interrupted. Verify the trigger and the `_portalAccountOperations.lockUntil` TTL policy before enabling shared accounts. Use a dedicated test identity to check deletion across multiple leagues. If automatic retries are exhausted, resolve the underlying failure, verify the exact pending operation, and update only its `retryRequestedAt` timestamp to trigger another attempt. Leave its pending marker in place until credential removal is confirmed.

## Hosting operation

The two branding builds share the Next.js admin code. Branded output uses a fixed Firebase organization and checks its server-owned brand before opening scoped data. The central portal uses the existing unbranded configuration.

```sh
npm --prefix apps/admin ci
./scripts/prepare-portal-hosting.sh fsl
./scripts/prepare-portal-hosting.sh hsl
firebase deploy --project jdb-league-hub --config firebase.portals.json --only hosting:league-hub-fsl-portal,hosting:league-hub-hsl-portal
```

Verify the title, sign-in page, and Apple app association independently on each domain. The dedicated Firebase origins are `league-hub-fsl-portal.web.app` and `league-hub-hsl-portal.web.app`. For a Hosting rollback, select the prior live release on the affected branded site. The existing `admin` and `marketing` targets are separate releases.

## Schedule readiness and safety

The schedule connector is a separate rollout. The League Hub consumer recognizes `silent-ice-hsl` and `silent-ice-fsl`. Each organization requires explicit enablement and reviewed season, team and division mappings. The Ref Buddy server export provides schedule fields only. Referee and assignment information stays in Ref Buddy.

Keep the new imports off until the Ref Buddy export returns current signed readiness for the exact league, season, teams, window and native divisions. Reconcile official game counts, identities, times, venues, postponed and cancelled games, and available results. The importer publishes an approved window of up to 400 games atomically and uses the start and end UTC offsets attested by Ref Buddy. It retains the last good schedule on missing or stale input, a competing source or an overlapping active season. Confirm the operator dashboard reports the provider and freshness. Roll back by disabling the affected organization's import, which leaves the last good schedule visible.

Deploy `syncRefBuddyPortalSchedules` as the only schedule Function target once the upstream service and `REF_BUDDY_PORTAL_SCHEDULE_SECRET` are ready. The Functions workflow reads the `REF_BUDDY_PORTAL_SCHEDULE_ENABLED` repository variable, which defaults to false. Enable the integration in the approved organization after verifying its live snapshot. Keep the second organization's integration disabled until its own snapshot qualifies.

The portal sign-in release deploys the listed Functions and shared rules, then the central admin web app. Use the separate Hosting configuration for the branded portals.

JPHL continues to use RAMP. A later JPHL switch requires comparison of both feeds, installed-client verification, preservation of existing result history, and a separate pilot and rollback plan.
