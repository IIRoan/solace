# Solace Calendar (native)

This app is configured for Expo/EAS under the `astralgrove` org with dashboard display name and project slug `solace-calendar`. It shares auth, E2EE, settings, push and UI primitives with `apps/native-mail` (Solace Mail) through `packages/native-core`.

## Current app identifiers

|                        | Production / preview | Development                        |
| ---------------------- | -------------------- | ---------------------------------- |
| App name               | Solace Calendar | Calendar Dev |
| Icon                   | `assets/icon.png` (logo + label) | `assets/icon-dev.png` (logo + label + DEV) |
| Deep-link scheme       | `solace` | `solace-dev` |
| iOS bundle identifier  | `onl.solace.calendar` | `onl.solace.calendar.dev` |
| Android application ID | `onl.solace.calendar` | `onl.solace.calendar.dev` |

EAS project: `@astralgrove/solace-calendar` (`4262422c-3b37-44aa-9074-efe6d194eb12`, defined in `packages/native-core/expo-apps.json`; `EXPO_PROJECT_ID` overrides it). Register `onl.solace.calendar` / `onl.solace.calendar.dev` (plus their `group.*` App Groups and NSE bundle IDs) in the Apple Developer account and add them to the site's `apple-app-site-association` `webcredentials` for passkeys.

Calendar moved to this EAS project during Apple-readiness preparation. It reuses the existing iOS signing material, Android keystores, native identifiers and update-channel names. Install a new native build to switch an existing installation to the new update endpoint; an ordinary OTA does not change the endpoint embedded in an older build. Keep the old `@astralgrove/solace` project (`1047b680-b99f-4671-9824-23b9a0487125`) until replacement builds, login, notifications and update checks are verified on devices. See the [migration checklist](../../docs/apple-app-store-readiness.md) and [Expo project-ID documentation](https://github.com/expo/fyi/blob/main/eas-project-id.md).

The device display name remains `Solace Calendar`. Canonical deep-link schemes stay `solace` / `solace-dev`; development builds additionally retain `exp+solace` for older Expo dev-client links and generate `exp+solace-calendar` for the new project.

`APP_VARIANT=development` is what switches the binary to the Dev name, icon, scheme, and `.dev` identifiers so both builds can sit on a device at once.

This app targets **Expo SDK 58** (React Native 0.88, React 19.3). EAS iOS builds use the `sdk-58` image. After upgrading Expo or native modules, rebuild the development client — OTA updates cannot replace native binaries.

## Update channels

| EAS profile   | `APP_VARIANT` | Channel       | Notes                                 |
| ------------- | ------------- | ------------- | ------------------------------------- |
| `development` | `development` | `development` | Dev client, internal, Dev icon        |
| `preview`     | `preview`     | `preview`     | Internal ad-hoc build, production icon |
| `testing`     | `preview`     | `testing`     | Internal ad-hoc testing build         |
| `testflight`  | `preview`     | `testing`     | App Store signing for TestFlight      |
| `production`  | `production`  | `master`      | App Store / Play, production icon     |

Runtime version uses the Expo **`appVersion`** policy (the shared version in `packages/native-core/expo-apps.json`) so OTAs keep matching installed binaries until you intentionally bump `version` and ship a new native build.

**Always publish updates via the profile helper** so `eas.json` build-profile `env` is applied and updates use the app config's runtime version:

```bash
bun run update:preview      # apps/native-calendar
bun run update:development
bun run update:master
```

Those scripts run `scripts/publish-update.ts`, which:
1. Reads the target channel/environment and inherited profile env from `eas.json`, then loads the shared EAS environment before validating and publishing
2. Uses the app config's `appVersion` runtime policy; an explicit `EAS_UPDATE_RUNTIME_VERSION` must equal this checkout's shared app version. Publish deliberately supported older runtimes from their matching release checkout

Changing native modules, Expo plugins, or app `version` requires a **new native build**, not only an OTA.

## Build upload contents

Both apps use the repository-root `.easignore`. It excludes local agent worktrees, caches, credentials and unrelated service/web source while retaining the shared native packages, patches, and every Bun workspace manifest. EAS uses this file instead of all `.gitignore` files, so keep secret and generated-file exclusions here too.

Run EAS commands from this app directory, using the CLI version in `packages/native-core/expo-apps.json` as CI does. Inspect the upload without starting a build:

```bash
eas build:inspect --platform ios --profile testflight --stage archive --output /tmp/solace-eas-archive
```

Choose a new output directory each time. A metadata-upload warning is separate from source upload/build status; inspect the actual build result before retrying a completed build. [Expo upload filtering](https://docs.expo.dev/build-reference/easignore/)

## Shared Expo configuration

Native identities and stable defaults are defined once in [`packages/native-core/expo-apps.json`](../../packages/native-core/expo-apps.json). Both `app.config.ts` files delegate to the shared builder in `packages/native-core/expo-config.ts`; update URLs, development IDs, App Groups and extension IDs are derived from that configuration. Both `metro.config.mts` files delegate to `packages/native-core/metro-config.mts`. `fingerprint.config.js` stays JavaScript because `@expo/fingerprint` reads only `.js`/`.cjs` config files.

Deployment values live in the `astralgrove` account's shared EAS environments:

| Variable | Environments | Purpose |
| --- | --- | --- |
| `SOLACE_API_URL` | development, preview, production | Backend origin |
| `SOLACE_APP_URL` | preview, production | Web and passkey origin |
| `SOLACE_ENABLE_IOS_ASSOCIATED_DOMAINS` | preview, production | Passkey associated-domain capability |

These are public app configuration values, never secrets. `eas.json` selects the variant and EAS environment through `APP_VARIANT` and `SOLACE_ENV_SOURCE=eas`. Builds and updates resolve the same values into `Constants.expoConfig.extra.runtimeEnvironment`, which native-core consumes. Local `.env` overrides are ignored for EAS deployment values. The pre-install build hook and OTA publisher reject missing required service values before building or publishing.

If Apple issues an encryption compliance code, set `SOLACE_IOS_ENCRYPTION_COMPLIANCE_CODE` on this app’s EAS project for each relevant build environment. It is embedded by the shared builder, which refuses it until `iosUsesNonExemptEncryption` in `packages/native-core/expo-apps.json` is `true`; keep app-specific approval codes out of the account-wide shared variables. Complete the export questionnaire and territory/filing requirements before review.

For local development, `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_APP_URL`, and optional `PASSKEY_ORIGIN` remain supported overrides. `EXPO_OWNER`, `EXPO_PROJECT_ID` and `EXPO_PROJECT_SLUG` can override the linked project for a fork; the repository's defaults need no overrides.

## Local env

Create `apps/native-calendar/.env` or `apps/native-calendar/.env.local` with:

```env
EXPO_PUBLIC_API_URL=https://api.example.com
EXPO_PUBLIC_APP_URL=https://app.example.com
APP_VARIANT=development
```

For local native development, `bun run dev` forces the app through the tunnel
URL you set in `CLOUDFLARED_PUBLIC_URL` (required) by:

- setting `APP_VARIANT=development` and starting the Expo **dev client**
- exporting `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_APP_URL`, and (unless you set it)
  `PASSKEY_ORIGIN` to the Cloudflare URL for the Expo process

```env
CLOUDFLARED_PUBLIC_URL=https://tunnel.example.com
```

It does not start the tunnel. Run `bun run cloudflared` from the repository root,
which runs `cloudflared tunnel run solace` with `~/.cloudflared/config.yml`;
override those in the root `.env` or your shell:

```env
CLOUDFLARED_TUNNEL_NAME=solace
# CLOUDFLARED_CONFIG=/absolute/path/to/config.yml
# CLOUDFLARED_TUNNEL_TOKEN=your-cloudflare-tunnel-token
```

If you need Expo without the tunnel wrapper, use:

```bash
bun run dev:expo
```

## Expo.dev setup

1. Sign in to `https://expo.dev`.
2. Create or choose the Expo account or organization that should own the app.
3. Select the existing `solace-calendar` project; do not create another replacement project.
4. Confirm its UUID matches the shared `expo-apps.json` identity.
5. For a fork, set `EXPO_OWNER` to the owning account.
6. For a fork, set both `EXPO_PROJECT_ID` and `EXPO_PROJECT_SLUG` to the linked project.
7. In the Expo dashboard, configure credentials:
   - Android: let Expo manage the keystore unless you already have one.
   - iOS: connect the Apple Developer account/team and let Expo manage certificates/profiles.
8. Configure the shared EAS service variables listed above.
9. Set `SOLACE_APP_URL` to the HTTPS web origin used for passkeys; the associated domain is derived from it.
10. Create or confirm EAS Update branches named `development`, `preview`, `testing`, and `master`.
11. Link each channel to the matching branch in Expo (`development`, `preview`, `testing`, `master`).

## Backend auth setup

Standalone native auth should use:

```env
MOBILE_AUTH_CALLBACK_URL=solace://api/auth
AUTH_COOKIE_SAME_SITE=none
PASSKEY_ORIGIN=https://app.example.com
```

The development client uses `solace-dev://api/auth`. The backend trusts the
production and dev schemes of both apps (`solace`, `solace-dev`, `solace-mail`, `solace-mail-dev`) by default
(`DEFAULT_MOBILE_AUTH_CALLBACK_URLS` in `apps/backend/src/http/origins.rs`).

Production backend values should also use HTTPS for `BACKEND_URL` and `FRONTEND_URL`.

## Native passkeys

- Native uses a browser-based Better Auth passkey bridge, so passkey actions work without native-only modules.
- EAS builds derive iOS `associatedDomains` from `SOLACE_APP_URL` when `SOLACE_ENABLE_IOS_ASSOCIATED_DOMAINS=true`; local builds use `EXPO_ENABLE_IOS_ASSOCIATED_DOMAINS=true` with the configured passkey/web origin.
- iOS still needs `https://<domain>/.well-known/apple-app-site-association`.
- Android still needs `https://<domain>/.well-known/assetlinks.json` with `delegate_permission/common.get_login_creds`.
- `SOLACE_APP_URL` (or the local `EXPO_PUBLIC_APP_URL` override) should point at a reachable HTTPS web deployment for the browser bridge.

## E2EE crypto

- Native WebCrypto comes from `react-native-quick-crypto`, installed at the Expo entry (`index.js`) before Expo Router loads any route. OpenPGP.js 6 requires `globalThis.crypto.subtle` while the module evaluates.
- Calendar E2EE uses that native `SubtleCrypto` via `createNativeCryptoProvider`. `expo-crypto` still supplies the CSPRNG (`getRandomValues`, `randomUUID`).
- Mail vault Argon2id and AES-GCM use the same native module, with `@noble/hashes` as the Jest / missing-module fallback for Argon2id only (AES-GCM has no JS fallback).
- Rebuild the development client after adding or upgrading `react-native-quick-crypto` so the Nitro module is linked.

## Build commands

From `apps/native-calendar`:

```bash
bun run build:dev:android
bun run build:preview:android
bun run build:android
bun run build:dev:ios
bun run build:preview:ios
bun run build:testing:ios
bun run build:testflight:ios
bun run build:ios
```

`build:android` and `build:ios` use the `production` profile. `build:testflight:ios` produces a store-signed beta on the `testing` channel; `build:testing:*` produces ad-hoc/APK builds on the same channel with the same preview environment.
`build:dev:*` produces a development client with the Calendar Dev icon and `.dev` bundle ID.

## OTA updates

Both apps look for a newer bundle at launch and on every return from the background, and download it without asking. A toast then offers **Restart** and stays until it is closed. The app never restarts by itself: without a tap on Restart, the update starts on the next cold launch. **Settings → App** shows the running version and can check or restart at any time.

To publish an update manually to the branch used by the production channel:

```bash
bun run update:production -- --message "production update"
```

To publish an update manually to the preview channel:

```bash
bun run update:preview -- --message "preview update"
```

To publish an update to the development-client channel:

```bash
bun run update:development -- --message "dev update"
```

To publish an update manually to testing and TestFlight builds:

```bash
bun run update:testing -- --message "testing update"
```

## GitHub automation

| Source | Build profile | Distribution | Update channel | EAS environment |
| --- | --- | --- | --- | --- |
| Trusted pull request | `development` | Dev client, ad-hoc/APK | `development` | `development` |
| Push to `testing` | `testing` | Ad-hoc/APK | `testing` | `preview` |
| Default-branch internal build | `preview` | Ad-hoc/APK | `preview` | `preview` |
| Automatic default-branch OTA | `production` | Installed production apps | `master` | `production` |
| Manual TestFlight build | `testflight` | App Store | `testing` | `preview` |
| Manual production release | `production` | App Store | `master` | `production` |

The production channel keeps its existing `master` name for installed-binary compatibility. `update:production` and the older `update:master` alias both resolve it from `eas.json`. Every push to the default branch (currently `master`, with `main` supported) starts **Expo Update**: native lint, typechecks and unit tests must pass before production OTA updates publish for both apps. A failed or cancelled check prevents publication. Internal builds keep the `preview` profile.

`scripts/native-release-config.ts` selects profiles for build and update workflows; metadata reads app names, the EAS CLI version and each app's channel/environment from shared configuration. Build and OTA workflows run native checks before publishing. Native E2E runs on pull requests, testing pushes and feature-branch dispatches; builds and journeys are skipped on `master`, `main` and the default branch itself. Internal artifact slots include `development`, `preview` and `testing`.

The **iOS App Store build** workflow runs after native checks and selects `testflight` or `production`; uploads require the default branch, and with the upload off any branch can dry-run the build. A Bun check confirms the resolved project, identifier, profile, channel and version, then `eas build --local` builds the signed `.ipa` on a GitHub macOS runner with signing credentials and the build number from EAS, and `eas submit --path` uploads that file to TestFlight (on by default). Artifacts contain the release fields and an EAS Metadata draft. Apple archive processing, privacy/export declarations and installed-device checks remain release requirements; see [the readiness checklist](../../docs/apple-app-store-readiness.md). Uploads require `submit.production.ios.ascAppId` and EAS App Store credentials/API key. Both apps and notification extensions are iPhone-only. Production OTA updates also support an explicit default-branch dispatch; native changes require a version bump and new binary under the app-version runtime policy.

To promote an uploaded production build, open **Actions → iOS App Store release → Run workflow** on the default branch. Choose the app, its version (for example, `1.0.6`), and the exact uploaded build number. Prepare that version in App Store Connect first, including What's New, screenshots, review access and any required declarations. The workflow preserves those listing fields, selects the build and sets Apple's “Automatically release this version” option (`AFTER_APPROVAL`) with no scheduled date before submitting for review; a successful run confirms submission, not approval. It uses the entered version rather than the checkout's current app version and does not rebuild or upload a binary.

Apple publishes the version automatically after approval, subject to App Store processing time. **Ready for Distribution** and processing releases are reported without another submission. Releases are serialized per app. Use a build created with the `production` profile: `testflight` embeds the preview environment, and Apple's API cannot verify the original EAS profile.

Configure repository secrets `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY` (the complete `.p8` contents) from an [App Store Connect team API key](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) with the App Manager role and access to the selected app. These secrets are separate from `EXPO_TOKEN` and the submission credentials managed by EAS. The release workflow uses Apple's API directly; it does not need a Mac or another release-tool dependency. If Apple rejects a request or a run is interrupted, check the version in App Store Connect before retrying; a retry reuses its review draft and skips versions already submitted with automatic release or already distributing. Review groups containing other items must be submitted in App Store Connect.

Required GitHub secret for builds and OTA updates:

- `EXPO_TOKEN`

The workflow publishes through the app's `scripts/publish-update.ts`. The shared publisher reads its channel and environment from `eas.json`, loads the EAS environment with `eas env:exec`, validates required service values and uses the app config's runtime version. The `testing` profile inherits `preview` while selecting its own channel. Native dependency or plugin changes require a version bump and a new binary before publishing an update for that runtime.

Deployment values are managed only in the shared EAS environment; neither GitHub Actions nor `eas.json` repeats the service URLs or reporting DSN. Publish through the profile helpers so variant selection, environment loading and validation stay consistent.

Note: PR-triggered publishes are skipped for forked repositories because GitHub does not expose secrets to untrusted PRs.

Native changes (SDK/RN, native dependencies, plugins, permissions, entitlements, extensions or embedded configuration) require updating the shared `version` in `packages/native-core/expo-apps.json` and building a new binary before OTA for that runtime. This checkout uses runtime `1.0.8`, which pairs the cookie-free Mail notification client with the scoped-preview Swift extension. Build and install this binary before publishing its OTA updates; older binaries remain on their matching runtime. Pure JS/assets can update compatible binaries on their configured channel. Do not override the runtime to send incompatible native changes to older installations.
