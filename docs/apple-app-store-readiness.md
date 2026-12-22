# Apple App Store readiness

Started 2026-10-28 on `chore/apple-app-store-readiness`, based on `origin/master` at `ce72eea5`. This checklist covers both native apps. Checked items distinguish user-confirmed account information, repository setup, and live Expo verification; they do not establish installed-device readiness.

## 1. Membership and Expo identity

- [x] Apple Developer membership exists, confirmed by the owner.
- [x] Create a dedicated Apple-readiness branch.
- [x] Create `@astralgrove/solace-calendar` with matching dashboard name and slug; retain the existing `solace-mail` project.
- [x] Copy Calendar's project environment variable, including its development/preview/production assignments.
- [x] Link the existing signing material for four current iOS app/extension identifiers and the two current Android keystores, without rotating or revoking credentials.
- [x] Recreate Calendar's `development`, `preview`, `testing` and `master` branches/channels, preserving mapping logic and pause/protection settings.
- [x] Copy the four remote iOS/Android build-version counters for current production/development identifiers.
- [x] Update Calendar's config to the new project UUID/update endpoint and retain the legacy `exp+solace` development-client scheme alongside its canonical `solace-dev` scheme.
- [x] Label the old project `solace-calendar-legacy` and retain its published updates, build history and credentials during migration.
- [x] Make the shared native "Browse Expo updates" link use the current app's configured owner and slug.
- [x] Correct both native READMEs to describe the existing `appVersion` runtime policy and select existing Expo projects during setup.
- [x] Centralize both Expo identities/defaults in `packages/native-core/expo-apps.json` and derive app configuration in one shared builder.
- [x] Configure namespaced shared EAS service variables and remove repeated deployment URLs/DSNs from both build profiles and the OTA workflow.
- [x] Resolve runtime API/web/reporting values from the processed Expo config and derive publishing channels/environments from `eas.json`, including inherited testing settings.
- [x] Add an offline repository rule rejecting repeated native deployment env values and fixed Solace service URLs.
- [ ] Verify the corrected updates link in installed Calendar and Mail development builds; store builds hide it with the other debugging tools.

| App      | Expo dashboard display name | Immutable project slug | Existing project UUID                  | Native production ID  |
| -------- | --------------------------- | ---------------------- | -------------------------------------- | --------------------- |
| Calendar | `solace-calendar`           | `solace-calendar`      | `4262422c-3b37-44aa-9074-efe6d194eb12` | `onl.solace.calendar` |
| Mail     | `solace-mail`               | `solace-mail`          | `abe3e4a0-5b68-47b4-9390-654d95f093bd` | `onl.solace.mail`     |

Expo project slugs are immutable, so Calendar now uses a new project with the requested slug. The new update endpoint is `https://u.expo.dev/4262422c-3b37-44aa-9074-efe6d194eb12`. Device names remain `Solace Calendar` and `Solace Mail`; auth storage, native identifiers, App Groups and canonical deep-link schemes are unchanged. Development builds also accept older `exp+solace` links and generate `exp+solace-calendar` links. Mail keeps its existing project and native identities. [Expo project IDs](https://github.com/expo/fyi/blob/main/eas-project-id.md)

The old project is still `@astralgrove/solace`, UUID `1047b680-b99f-4671-9824-23b9a0487125`, displayed as `solace-calendar-legacy`. Installed binaries keep their embedded update endpoint until replaced by a new native build; an ordinary OTA cannot migrate that native setting. Existing build and update history remains in the old project and was not transferred to the new one. [EAS Update configuration](https://docs.expo.dev/eas-update/getting-started/)

### Complete the Calendar migration before deleting the old project

- [x] Build a replacement Calendar store binary for the new project: TestFlight build `4110cc4a-b317-4fb9-9f32-6c06211fee36` finished successfully. Installation/migration acceptance remains pending below.
- [ ] Verify its archive uses the new project/update URL and the existing bundle/application identifier, signing identity, App Groups and keychain access.
- [ ] Install it over an existing current Calendar installation and verify login, encrypted data access, notifications, canonical deep links, legacy development links and update checks.
- [x] Confirm repository/CI configuration on the default branch points to the new project (PR #108 merged).
- [x] After PR #108 merged, back up and remove obsolete project-scoped `EXPO_PUBLIC_API_URL` variables from the two current projects. Live readback confirms shared `SOLACE_*` inheritance; the legacy Calendar project is untouched.
- [x] Save source/destination metadata, signing references, version counters, update-record IDs and a working-tree rollback patch in `<operator backups>/solace/expo-project-migration/20261028T094712Z`.
- [ ] Archive the required old build/update artifacts for recovery before deleting the source project.
- [ ] After replacement installations are confirmed, delete only the old project UUID `1047b680-b99f-4671-9824-23b9a0487125` and verify remote completion without revoking shared signing material or changing Mail.

## 2. Apple app records and EAS credentials

- [ ] Verify the intended Apple developer team and publisher identity.
- [x] Create or verify separate App Store Connect app records for `onl.solace.calendar` (Apple ID `6828036308`) and `onl.solace.mail` (`6828036995`).
- [x] Set each app's `submit.production.ios.ascAppId` in its `eas.json`.
- [x] Provision App Store distribution profiles/certificates for both main apps and their notification extensions; verified through EAS after the owner’s interactive setup.
- [x] Configure EAS-managed submission credentials/API keys and link the App Store Connect app records: the 2026-10-30 store run (`41075415976`, macOS 26 image) found the API key set up and submitted both apps for Apple processing.
- [ ] Verify signing for both main apps and their `.NotificationService` extensions, App Groups, push notifications and associated domains.
- [ ] Complete required Apple agreements, age ratings, launch territories and EU trader declarations.

Existing production build and submission scripts are in both apps' `package.json`; both `submit.production` profiles name their App Store Connect app. EAS can manage signing and uploads from Linux. [EAS Submit](https://docs.expo.dev/submit/ios/)

Live EAS inspection on 2026-10-28 found stored credentials for the current main-app and extension identifiers under team `HXJACWP87H`. The current Calendar references were copied to the new project; the initial snapshot had only ad-hoc profiles. After the owner’s interactive setup, both apps and their notification extensions also have App Store profiles. Neither new Calendar nor Mail has an App Store Connect app connection or a submission API key assigned to its iOS credentials. This does not establish whether app records already exist in Apple's dashboard or whether stored signing credentials are still valid. The old Calendar project also has legacy `onl.solace.mobile` credential records; these were retained there. Its latest cloud build records use that older identifier; the new Calendar project and Mail had no cloud build records at migration preparation, which does not establish the state of CI-local builds.

## 3. Privacy and support

- [x] Expand `apps/web/app/privacy/page.tsx` with source-verified retention/deletion windows and provider information, using the shared support contact.
- [x] Add accessible privacy-policy and support links to both native apps through shared App settings and signed-out native auth screens, plus web account settings and public navigation.
- [x] Implement a public `/support` page with account/recovery/deletion help and public bug reporting; derive both native links from the build’s configured website.
- [x] Confirm `support@solace.onl` with the owner and set `supportEmail` once in `packages/calendar-core/src/product-info.json`.
- [x] Provision the support address as an enabled alias on the owner’s existing mailbox. Verify admin readback and public SMTP recipient acceptance (250), resetting without sending a message; save private before/after metadata and a rollback patch outside Git.
- [ ] Deploy the public pages and verify support/privacy links from signed-out web and installed apps. Deployed: `https://solace.onl/privacy` and `/support` return 200 (2026-11-01); installed-app links remain.
- [x] Prepare the source-based data-processing inventory below for both apps.
- [ ] Confirm App Privacy classifications against the release archives, deployed providers and Apple’s definitions, and publish both app records. Answers are entered but unpublished in both records: contact info, user ID, device ID (push token), photos (avatar), other user content and, for Mail, emails are linked to the user and used only for app functionality; nothing is used for tracking. Error reporting was removed, so neither app declares diagnostics.
- [x] Add explicit no-tracking manifests for both main apps and the shared notification extension, retain Expo/React Native SDK reason aggregation, and test the extension plugin against a generated Xcode project.
- [ ] Inspect the real signed archives and required API reasons, including SDK coverage and whether each declared reason matches actual use.
- [x] Remove camera and microphone access code from the iOS binaries: `patches/expo-image-picker@58.0.10.patch` strips the unused camera APIs, and `scripts/tests/ios-no-camera.test.ts` fails CI if any native dependency references them (Apple rejects such code without a purpose string).
- [x] Show the Debugging settings, their search entries and the Expo updates link only in development builds (`SHOW_DEBUG_TOOLS` in native-core `lib/constants.ts`), so TestFlight and App Store builds carry no developer tools.
- [x] Determine export-compliance requirements: Apple's App Encryption Documentation questionnaire (standard algorithms in addition to the OS, not distributed in France) answers that no documents are needed, so both apps declare `ITSAppUsesNonExemptEncryption: false`. France stays excluded from both apps' availability until a French encryption declaration is filed.

`true` without an Apple-issued `ITSEncryptionExportComplianceCode` fails upload with ITMS-90592 (Mail build 4, 2026-10-28). Account deletion already exists in shared native settings and the Rust API; validate it rather than introducing a second deletion flow. [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/), [App Privacy](https://developer.apple.com/app-store/app-privacy-details/), [Expo privacy manifests](https://docs.expo.dev/guides/apple-privacy/), [Apple encryption declarations](https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance/)

## 4. Production release controls

- [x] Gate production OTA publishing behind successful native lint, typechecks and unit tests on every default-branch push; explicit default-branch dispatches remain available.
- [x] Share build/update routing: trusted PRs use development, testing-branch pushes use testing, and default-branch pushes publish production OTAs while internal builds use preview. Profile channels and environments come from `eas.json`.
- [x] Add matching testing internal artifacts and a separate store-distribution TestFlight profile on the testing channel; keep production's existing master channel for binary compatibility.
- [x] Document native-dependency/plugin changes requiring an app-version bump and new binary under the existing `appVersion` policy (below and both native READMEs).
- [x] The GitHub macOS runner builds the signed IPA with EAS-managed credentials. Verify the app, profile, version and source commit before submitting that artifact with EAS.
- [ ] Implement OTA update signing for both apps. Keep the private key outside EAS variables. Validate the embedded certificate, test expiry and rejection of unsigned updates, and plan a version bump and replacement binaries for rotation. See the [original signing proposal](https://github.com/IIRoan/solace/blob/5bb0e34eba0fdaa48fb4565255ed5d29355f3f1b/plans/005-security-mail-calendar.md#L258-L372).
- [ ] Test OTA installation, deferred installation and rollback on compatible release binaries.
- [x] Confirm live EAS service values resolve the production API and website and `webcredentials` origin for both store profiles. API health is 200.
- [x] Implement the public passkey-association route from shared bundle identifiers and an environment-specific `SOLACE_APPLE_TEAM_ID`; return 404 when the team is absent/invalid.
- [ ] Deploy and verify the website’s passkey association file. Deployed: on 2026-11-01 `https://solace.onl/.well-known/apple-app-site-association` returns `application/json` authorizing `HXJACWP87H.onl.solace.calendar` and `HXJACWP87H.onl.solace.mail`; passkey sign-in on a device remains.
- [x] Retain internal development/preview builds, add testing, and provide a separate manually dispatched iOS App Store workflow with optional TestFlight submission and App Store Connect ID preflight.

## 5. Reviewer access and onboarding

- [x] Prepare a dedicated reviewer account through a normally accepted invite, with mailbox provisioning and E2EE setup completed: `appreview@solace.onl` (Avery Collins), 2026-11-01, from an operator-issued invite row; sign-up, E2EE and mailbox ran through the normal web flow. Credentials are in the App Store Connect review record and the `APP_REVIEW_*` repository secrets.
- [x] Prepare a synthetic calendar fixture and review walkthrough below, with sample mail instructions that use the normal send flow.
- [ ] Load the samples into the dedicated reviewer account and verify its credentials with the selected binaries. Mail samples are loaded: synthetic senders `maya.lindqvist@solace.onl` and `jonas.weber@solace.onl` (invited from the review account) sent five encrypted messages plus a reply thread and a calendar invitation. Binary sign-in is verified by the screenshot workflow.
- [x] Ensure reviewer access does not depend on the operator's personal passkey or device: the account has no passkey and unlocks from its password envelope on a fresh simulator.
- [x] Explain invite-only onboarding and the relationship between Calendar and Mail in draft review notes and separate listing copy; verify the final App Store Connect notes before submission.
- [ ] Confirm backend and support availability throughout review.

Native signup currently requires an invite, and Mail provisioning requires mailbox approval. Native login uses first-party email/password with passkey step-up; adding Sign in with Apple is conditional on future login choices. No native purchase integration was found in the initial audit; payment/IAP work is conditional on the launch business model. [Apple review guidelines](https://developer.apple.com/app-store/review/guidelines/)

## 6. Verification and TestFlight

- [x] Pass local repository lint, both root TypeScript checks, relevant tests and the full required Rust check for this follow-up; CI and installed-device evidence are separate.
- [ ] Run dependency compatibility checks and Expo Doctor for both apps on the release commit. Verify the Xcode and iOS SDK versions in the build logs and confirm Apple processed each archive.
- [ ] Record the actual build image/SDK for each release and recheck Apple’s requirements before submission.
- [ ] Build each app's production/store profile with `bun run build:ios` from its app directory.
- [ ] Inspect signed identities, matching extension versions, entitlements and privacy manifests in the archives.
- [ ] Upload the selected production builds with `bun run submit:ios`, recording each exact build ID and source commit.
- [ ] Configure internal TestFlight testers; complete Beta App Review before distributing to external testers where required.

Existing development/preview profiles use `distribution: internal`; their QR/ad-hoc IPAs do not substitute for store-signed TestFlight builds. [Expo TestFlight](https://docs.expo.dev/submit/testflight/), [Apple build requirements](https://developer.apple.com/news/upcoming-requirements/)

`testing` is an internal build on channel `testing`; `testflight` inherits production's store distribution and version increment while using the same testing channel and preview environment. The iOS App Store workflow selects `testflight` or `production` from the default branch; both use `submit.production` for an optional upload. Production's embedded update channel remains `master`. Default-branch pushes publish production updates through `.github/workflows/expo-update.yml` after checks pass. [Expo deployment channels](https://docs.expo.dev/eas-update/deployment/)

## 7. Installed-device acceptance

- [x] Configure both main apps and notification extensions for iPhone only, as confirmed by the owner; target iOS 16.4 or later.
- [ ] Test both apps on iPhone, including the minimum supported iOS version and a current version.
- [ ] Verify fresh install, signup, sign-in, session renewal, password reset, encryption unlock/recovery, offline startup, sign-out and account switching.
- [ ] Verify account deletion using disposable accounts, including mailbox/avatar deletion and local cache/keychain cleanup.
- [ ] Verify Calendar event CRUD, recurrence, timezones, invitations and reminders.
- [ ] Verify Mail send/receive, attachments, search and offline restoration.
- [ ] Verify Mail-to-Calendar deep links with Calendar installed and absent.
- [ ] Verify notification delivery, decrypted previews and taps while foregrounded, backgrounded, locked and terminated.
- [ ] Verify denied permissions, icons/splash screens, keyboard/sheet behavior, VoiceOver, larger text, light/dark themes and reduced motion.
- [ ] Record the tested binary IDs and any OTA versions used; automated tests do not establish these device results.

## 8. Listings, review and launch

- [x] Prepare separate names, subtitles, descriptions, keywords and configured support/privacy URLs as EAS Metadata drafts from shared identity/listing/product files.
- [ ] Confirm publisher/copyright, primary/secondary categories, age ratings and launch territories; capture the required iPhone screenshots with synthetic data. The release workflow sets `AFTER_APPROVAL` for automatic release after approval. Screenshots come from `.github/workflows/app-store-screenshots.yml` (real production app on a 6.9" simulator, Maestro flow in `apps/native-mail/.maestro/`).
- [x] Generate reviewable `store.config.draft.json` files in the store workflow without pushing metadata or defaulting legal/age-rating answers.
- [ ] Review the generated metadata and publish approved listing fields through EAS Metadata or App Store Connect; finish unsupported fields/screenshots in App Store Connect.
- [ ] Select the exact tested builds, complete declarations and reviewer instructions, and submit both apps for App Review.
- [ ] Resolve review feedback and choose the public release timing.
- [ ] Verify public downloads, login, notifications, and support access after release.

EAS Submit uploads a binary; public App Review and release remain separate App Store Connect steps. EAS Metadata is optional and currently beta. [EAS Submit](https://docs.expo.dev/submit/ios/), [EAS Metadata](https://docs.expo.dev/eas/metadata/)

## Release preparation added after PR #108

This follow-up implements repository work on `feat/apple-readiness-privacy-and-release-checks`. Checkmarks for pages, manifests, tooling and drafts mean implementation exists. They do not mean those pages are deployed, an archive has passed Apple's processing, or a reviewer account/device has been tested.

### Shared inputs and native runtime

- Expo identity, native version and extension target settings: `packages/native-core/expo-apps.json`.
- Public support/privacy routes and contact: `packages/calendar-core/src/product-info.json`. The public website origin comes from the selected EAS environment's `SOLACE_APP_URL`; listings and in-app links derive from it. The owner approved `support@solace.onl`; receiving-account routing is operational state and stays outside Git.
- Separate Calendar/Mail subtitle, description and keyword drafts: `packages/native-core/store-listings.json`.

Read the version from the release commit’s `packages/native-core/expo-apps.json`. With the `appVersion` runtime policy, changes to SDK/RN versions, native dependencies, config plugins, entitlements, permissions, app extensions or embedded configuration require a version bump in the shared settings and a new binary for each affected app. Pure JS/assets may use OTA only within a compatible runtime. Never force a new native bundle onto an older runtime with `EAS_UPDATE_RUNTIME_VERSION`; old runtime binaries keep their existing compatible updates. Rebuild and test TestFlight first, then build/test the production channel; keep the exact prior compatible update/build references for rollback.

### EAS builds, submission and metadata drafts

Dispatch **iOS App Store build** from the default branch with `testflight` or `production` (with the upload off, any branch can dry-run it). Native checks and a small Bun preflight of the resolved app/profile/channel/version run first, then `eas build --local` builds the signed app on a GitHub macOS runner with EAS-managed credentials and remote build number. `eas submit --path` (on by default) uploads that same `.ipa`. The workflow retains public release fields and a listing draft; it excludes raw environment/configuration, credentials and signed artifact URLs.

EAS owns certificate/profile management and the upload; the runner owns the native build. Apple processes the archive and reports upload issues. This workflow does not download/unzip IPAs or reimplement code-signature, provisioning or SDK validation. Review the workflow’s build logs and Apple’s processing results, verify privacy/API reasons using the release archive, and perform the installed-device acceptance above. Upload success does not establish export compliance, metadata approval, device behavior or public App Review. [EAS Build](https://docs.expo.dev/build/introduction/), [EAS Submit](https://docs.expo.dev/submit/ios/)

For initial signing setup, authenticate interactively from each app directory:

```bash
eas credentials:configure-build --platform ios --profile testflight
eas credentials --platform ios
```

Reuse valid distribution certificates, configure App Store profiles for the app and notification extension, and assign an App Store Connect API key for non-interactive submission. Set each app’s actual Apple ID in `submit.production.ios.ascAppId`; never guess it from its bundle ID. The cached Apple session was expired during preparation, so account setup is pending authentication by the owner.

As checked on 2026-11-20, App Store Connect warns (ITMS-90725) that uploads need the iOS 27 SDK from April 2027, so the store, internal and E2E iOS builds run on GitHub's `xcode-27` image with Xcode 27.1 pinned through `DEVELOPER_DIR`. Keep the SDK-specific alias and recheck Expo’s image and Apple’s current requirements before release, using build logs and Apple processing as release evidence. [Apple upload requirements](https://developer.apple.com/news/upcoming-requirements/), [Expo images](https://docs.expo.dev/build-reference/infrastructure/)

The workflow generates EAS Metadata `store.config.draft.json` from shared identities/listing copy and the selected environment’s website. Review its URLs and copy, supply publisher/copyright, categories, age ratings and other required declarations, and set `submit.production.ios.metadataPath` to an approved file before `eas metadata:push --profile production`. The draft is not pushed automatically and omits age-rating defaults. Verify public support/privacy URLs after deployment. [EAS Metadata configuration](https://docs.expo.dev/eas/metadata/config/)

### App Privacy data inventory for owner review

These are source findings and candidate disclosure areas, not finalized Apple questionnaire answers. Review Apple's definitions for collection, optional disclosure and linkage, including hosting/delivery providers and diagnostics. Encryption by itself does not settle whether information is collected. No advertising, tracking or session-replay SDK is permitted by repository rules. [Apple App Privacy definitions](https://developer.apple.com/app-store/app-privacy-details/)

| Processing area            | Data and purpose                                                                                                                                                                                                                                                                         | Scope / release verification                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account and authentication | Email, display name, opaque account IDs, authentication credentials/session records, invite and security state operate the account. Avatar uploads are re-encoded and stored privately, without E2EE.                                                                                    | Both apps; examine contact info, user identifiers and user-content disclosures. Confirm account-linked fields and the live deletion flow.                                     |
| Calendar                   | Titles/descriptions/locations and calendar/category names are encrypted client-side; scheduling/sharing metadata and participant addresses remain readable. Subscription feeds and invitation delivery have separate readable-content limits.                                            | Calendar and shared account services; verify public/subscribed/shared/invitation flows and the privacy page's existing encryption exceptions.                                 |
| Mail                       | Messages, attachments, addresses, contacts and mailbox metadata support send/receive, storage and search. Normal email is readable during ordinary delivery; encrypted storage/OpenPGP do not make every mail flow E2EE. Known backend token/ingestion gaps remain documented in AGENTS. | Mail; assess emails/text messages, contacts and other content. Confirm the deployed vault/delivery behavior and on-device search boundaries.                                  |
| Push and extension | APNs token, opaque identifiers, delivery settings and encrypted reminder title. Calendar decrypts reminders on-device. Mail uses an `np1` preview credential bound to the session and push registration. | Verify locked-device fallback and sign-out cleanup for both apps. |
| Diagnostics                | None: error reporting (Errex) was removed from the web, native apps, API and worker, and repository rules ban crash/error-reporting SDKs. No third-party analytics. API logs use categories and request IDs and stay with the hosting provider. | Both apps; confirm the release archives contain no crash-reporting SDK. |
| Hosting and delivery       | Check the release deployment against `.zeabur/README.md` for web, API, database, mail and notifications. Expo handles updates and Apple delivers APNs. Providers receive necessary connection metadata.                                                                             | Confirm provider contracts, regions, operational logs/backups and actual retention; account sessions themselves do not retain IP/user-agent metadata.                         |
| Local device data          | Secure-store/keychain auth and keys, encrypted Mail snapshot and optional encrypted search index; no persistent query cache. Photo permission is used for a selected avatar; camera/microphone permission is disabled.                                                                   | Both apps; confirm sign-out/account-switch deletion and permission strings in the built archive. Local-only processing and server transfers need separate review.             |

Retention source: `apps/notifications/src/retention.rs`; account deletion: `apps/backend/src/account/{service,queries}.rs`; payload/log scrubbing: shared `redaction-policy.ts` and client report-redaction helpers. The public policy lists live cleanup eligibility windows and does not promise unverified backup purge times. Confirm a private contact route before declaring privacy/support readiness complete.

### Privacy-manifest and encryption evidence

The shared app config explicitly sets `NSPrivacyTracking: false` with no tracking domains. React Native/Expo retain their default SDK manifest aggregation. Source manifests in React Native and Expo FileSystem declare required reasons such as UserDefaults, file timestamps and disk space; the actual release archive still needs inspection for SDK coverage and required reasons. The Swift notification extension uses CryptoKit, Security/keychain, ephemeral URLSession and UserNotifications; this source inspection found no direct UserDefaults, disk-space, boot-time or file-timestamp API call to assign an extension-specific required reason. Do not add arbitrary reason codes to make validation pass. Compare the actual binary/SDK inventory with Apple's approved reasons, and use Xcode's privacy report to review collection declarations and SDK coverage. [Expo privacy manifests](https://docs.expo.dev/guides/apple-privacy/)

For the export-compliance determination, inventory at least `packages/e2ee` (AES-GCM-256, RSA-OAEP-4096, HMAC-SHA-256), native `react-native-quick-crypto`, Argon2id and OpenPGP usage, HTTPS transport and the CryptoKit notification extension. Record which functions are implemented by the OS versus bundled libraries, the distribution territories, the applicable exemption basis and any required filing/Apple documents. Apple's questionnaire requires no documents for these standard algorithms outside France, so the central config declares `false`. Apple’s documentation lists a French declaration for bundled standard encryption when distributing in France; to add France, file it, set the flag back to `true` and supply Apple's issued code through the app/project-scoped EAS variable `SOLACE_IOS_ENCRYPTION_COMPLIANCE_CODE`, separately for each app and relevant build environment. Do not share one app’s approval code across both projects. Update the native version if embedded configuration changes after a binary exists. [Apple export-compliance process](https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance/)

### Reviewer setup and walkthrough draft

1. Use the normal invite flow to create a dedicated non-personal review account. Accept the invite, complete authentication/E2EE setup, and let Mail provision its mailbox normally; do not bypass invite approval or insert account records manually.
2. Confirm fresh-device email/password login and encrypted-data unlock without an operator's personal passkey. Supply the necessary credentials/unlock instructions privately in App Store Connect review information, never in this repository, screenshots, CI artifacts or public issues. Keep the account usable throughout review.
3. Import `docs/apple-review-fixtures/apple-review-calendar.ics` through Calendar's **Import an .ics file** flow into a synthetic calendar. Navigate to January 2030; edit/move the planning event and inspect the four weekly check-ins. Also create a current-day event with a near-future reminder to exercise notification delivery.
4. In Mail, send a message to the review account's own actual mailbox with subject `Welcome to the sample inbox` and a plain synthetic body. Reply with `Sample reply for App Review`; add a small synthetic text attachment and a label. Use the regular send flow and confirm delivery, threading, attachment access, on-device search and offline reopening. The fixtures contain no real addresses or user data.
5. Verify Calendar creation/edit/recurrence/invites and Mail send/receive/attachments. Test the Mail-to-Calendar event link with Calendar installed and absent. Open **Account → App → Help and privacy** in each native app and the web account help links; confirm they reach the configured public site.
6. Test deletion with a separate disposable invited account so the review credentials remain available. Record exact binary build IDs, source commit, runtime/channel, device/OS and results. Capture the listing screenshots from the synthetic data only.

Draft reviewer explanation: “Solace currently uses invitation-only account creation. The review account is already activated with its mailbox and encryption setup complete. Calendar and Mail are separate apps using the same account, and each can be reviewed independently; Mail can open event details in Calendar. Account deletion is available in Account settings. The public support and privacy links are available in App settings. Credentials, encryption-unlock instructions and any additional security steps are supplied privately in this review record.” Replace this draft with the exact tested account steps before submitting; do not claim setup is complete until verified.

## Historical release records (October–November 2026)

These results apply only to the builds and infrastructure tested at the time. Verify the current release using sections 6–8 above.

### Review-guideline audit (2026-11-01)

Audit of both apps' resolved production config (`expo config --type introspect`, Expo's real `template.tgz`) and in-app flows against the App Review Guidelines, on `chore/app-store-submission-audit`.

- Fixed: `expo-secure-store` injected Expo's generic `NSFaceIDUsageDescription` (“Allow $(PRODUCT_NAME) to access your Face ID biometric data.”). Neither app uses Face ID (passkeys use the system prompt), so `faceIDPermission: false` drops it (5.1.1(ii)). Shared native version bumped to `1.0.4` for the Info.plist change.
- Fixed: Riftbound settings named Riot Games' game with no notice; both platforms now show Riot's standard unofficial-product disclaimer (5.2.1).
- Fixed: account-deletion copy on web and native now says the mailbox and its mail are deleted, matching `account::service::delete` (5.1.1(v)).
- Verified compliant: resolved Info.plist has only the photo-library purpose string (profile picture only, matches use), no camera/microphone/Face ID, no `UIBackgroundModes`; ATS keeps `NSAllowsArbitraryLoads: false`; the dev launcher's Bonjour/local-network keys are stripped by its Release build phase; App icons are 1024×1024 without alpha; `OpenSSL-Universal ~> 3.6.2000` ships a signed privacy manifest (ITMS-91061/91065); the extension uses no required-reason API; store builds register APNs as `production`; listing title/subtitle/keyword/description lengths fit Apple's limits; account deletion is in-app (4 taps) and calls `DELETE /api/account`; no third-party login (4.8 n/a), no purchase/pricing links (3.1.1), push is optional with only the system prompt, Mail→Calendar falls back to a toast when Calendar is absent (4.2.3), Mail has Report spam / Not spam, Mail HTML renders sanitized without scripts.
- Fixed: TestFlight and App Store builds no longer name their release channel (`MASTER`/`TESTING`) in Settings → App → Updates, its diagnostics or the update prompt (`visibleChannelLabel` in native-core `lib/app-update.ts`); development builds keep it.
- Owner decision: Riftbound's read of public `playriftbound.com/api/gql` data is a minor use and stays (5.2.2 accepted).

### Mail product page (2026-11-01)

- Version 1.0.4 uses build 10, which contains the reply-quote and VoiceOver sheet fixes (#136) and the web quick-reply sender name (#135).
- Screenshots come from the real production app on an iPhone 17 Pro Max simulator (`app-store-screenshots.yml`; the signed simulator build is cached, so flow-only changes skip the 30-minute build), in light and dark. Each one is framed with a headline and one plain-language line (no feature pills or icon lists). The 1.0.4 Media Manager holds four in the required "iPhone with Dynamic Island (medium display)" slot (1206 x 2622) and four in the large-display slot (1320 x 2868), alternating light and dark: inbox ("Your inbox, quietly encrypted"), conversation ("Private by design"), reply ("Answer right from the thread") and Settings ("No ads. No tracking.").
- The reviewer's "Studio walkthrough" thread was re-sent after #135 shipped, so both sides carry display names (Avery Collins, Maya Lindqvist) in the captures.
- Nothing has been submitted: Add for Review and Submit for Review are left to the owner.


### Calendar product page (2026-11-04)

- Version 1.0.4 (renamed from 1.0.2) uses the newest master build. Build 11 brought the text-free icon (#162); the view-switch fix (#163) ships in the build after it. Release is manual.
- App Information: Productivity and Business; content rights "yes, with rights" (subscribed and holiday feeds, invitations); age rating 4+ with only Messaging and Chat (invitations to chosen people), no user-generated content because events are private; not a regulated medical device; EU non-trader. Price is free, France stays excluded, and Mac and Vision Pro availability is off for both apps (iPhone only, untested elsewhere). App Privacy was already published.
- Review information matches Mail's: the same reviewer account, contact and manual release, with Calendar-specific notes. The review account's Work, Personal and Family calendars hold a sample week that repeats weekly until 2027-03-01 (`docs/apple-review-fixtures/apple-review-week-*.ics`, imported through the web Import .ics File flow so it is encrypted on the device), plus Maya's unanswered "Studio walkthrough" invitation on 2026-11-05.
- Screenshots come from `app-store-screenshots.yml` dispatched with `app: calendar` (the workflow runs one job per app, so Calendar captures never sign Mail's review account in). Four frames in Mail's style alternate light and dark: week ("Your week at a glance"), event detail ("Private by design"), agenda ("Everything coming up") and Settings ("No ads. No tracking."), in both the required 6.3" and the 6.9" slots.
- App Accessibility drafts for both apps declare Dark Interface and Reduced Motion on iPhone only; VoiceOver, Voice Control, Larger Text, contrast and colour wait for device testing. Apple publishes accessibility support only after a version is released.
- Native Calendar's command palette has no entry point, so the listing makes no search claim.
- Nothing has been submitted: Add for Review and Submit for Review are left to the owner.
