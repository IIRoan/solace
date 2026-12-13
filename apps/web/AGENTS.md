GitHub issues and PRs follow [CONTRIBUTING.md](../../CONTRIBUTING.md) and root AGENTS §5: use native issue Type, Priority and Stage, relevant milestones and relationships, and one or two PR labels chosen by outcome. Keep metadata current and verify it after changes.

Subscribed calendar names are sealed in the shared client. Background sealing sends the subscription's opaque `nameRevision` as `expectedNameRevision`; the API compares it under row locks so a newer rename wins, and database triggers discard search tokens from older API instances during deployment.

Historical names/settings, feed URLs and saved trash events/reminders use shared `GET/PUT /api/e2ee/retained-content` ciphertext/version CAS; preserve full JSON or notification bytes and original-ID AAD, serialize trash writes with restore/purge, and keep `WebE2eeProvider.captureSessionGuard` bound to one unlock through HTTP `isCurrent`. Compact reminders authenticate their root on-device. Custom folder resealing uses the shared JMAP client with `ifInState`, never placeholders or plaintext. Activation and traversal do not prove historical completion or permit key retirement.

Auth uses rolling 14-day app and passkey sessions; Better Auth checks hourly and on focus/reconnect, with renewal cookies forwarded by the API.

The root layout holds only what every page needs (theme, fonts, toasts, route transitions, `SurfaceMotionProvider`). `QueryProvider` (session guard, E2EE bootstrap), `SettingsProvider` and `CalendarProvider` live in `app/(app)/layout.tsx`; a route that needs them goes inside `app/(app)/`, and public pages stay outside so they never load mail, calendar or crypto code. The landing page is server-rendered with no session gate: `proxy.ts` redirects `/` to `/home` when a Better Auth session cookie (`__Secure-better-auth.session_token` or `better-auth.session_token`) is present, and the lazily loaded `LandingSessionRedirect` covers sessions the cookie check cannot see.

Fresh password sign-ins migrate legacy account keys through `PUT /api/e2ee/migrate` using compare-and-replace and proof of the current derived auth key. A fresh AES account key retains the old key inside its encrypted keyring; local AES device wrapping keys stay non-extractable in IndexedDB. New mail vaults seal their fresh secret only under account key version 2. Keep legacy readers and preserve session guards around migration writes; shared defaults live in `calendar-core` `crypto-policy.json`. Mail-v3 signing and 256-bit `SR2` recovery are mandatory, with no server capability flag or older writer fallback. Solace is pre-release: old binaries and recovery formats need not remain compatible. Rollout and retirement rules live in `docs/post-quantum-migration.md` and `docs/crypto-policy.md` at the repository root.

Calendar’s Riftbound palette settings also ship in native Calendar’s account drawer. Preferences stay sealed; `/api/riftbound` returns public store/events and registered-identity hashes, never accepts a Riot ID or login. Matching and encryption run on-device for the past 30 days and upcoming events while Calendar is open; the existing ICS import skips duplicates for Riftbound and a sealed ledger of imported IDs keeps deleted copies gone; existing imports are not automatically edited or deleted. Registered-only matching is opt-in because imported times can reveal the Riot ID to the server.

Public `/privacy`, `/support` and `/licenses` pages share their routes/contact configuration with native help settings and store metadata through `packages/calendar-core/src/product-info.json`; `/licenses` and native's in-app licenses page both render `third-party-notices.json` (`bun run notices`).

The public `/.well-known/apple-app-site-association` route authorizes native passkeys for the two release bundle IDs from `packages/native-core/expo-apps.json`, under the environment’s `SOLACE_APPLE_TEAM_ID`. It returns 404 when the team is unset or invalid; configure it on the website used by each native build’s associated domain. The static `public/.well-known/security.txt` must stay identical to the API and mail copies; `scripts/tests/security-txt.test.ts` checks that and fails 60 days before `Expires`.

Links clicked in mail open `/mail/link#<opaque id>` in a new tab; the reader tab answers over `BroadcastChannel` `solace:mail-link` and the page drops the fragment on load, so no mail URL or address ever sits in a Solace URL. An RFC 8058 one-click unsubscribe arrives the same way (`kind: "unsubscribe"`, https only) and the page posts its form to the sender; only this route's CSP allows `form-action https:` and it sends no referrer. It returns to Mail only through a full page load (`openMailDocument`), so `/mail` never inherits that CSP; a mailto link continues as `/mail#<opaque id>`, which Mail resolves the same way.

Mail uses the API's JMAP proxy. The API and notifications reach the private keyed Stalwart gate on Zeabur.
Decrypted mail is parsed in `workers/mail-crypto.worker.ts` by the shared bounded parser (`calendar-core` `mail-mime-parser.ts`, root AGENTS §8); the page receives its bounded text, HTML and attachments, never the whole decrypted message.
Public JMAP at `mail.solace.onl` goes through the Webdock Traefik ingress and the Zeabur public mail gateway on port 8082. SMTP uses `mx.solace.onl` and `mx2.solace.onl`. Users sign in only through Solace. The operator-only `/admin` entry requires an explicit `STALWART_ADMIN_URL`; an unconfigured environment returns 404 instead of redirecting to production. Stalwart keeps its own origin; its UI and sign-in open only to a live Solace session whose user ID is explicitly allowlisted (`SOLACE_ADMIN_AUTH_URL`, existing passkey checks), with no operator IP allowlist, and stay closed while that URL is unset. The authorizer is key-gated and rate-limited, and login redirects use `SOLACE_ADMIN_LOGIN_URL`. Public JMAP stays independent. This operator tooling has no native screen.

Every backend change ships with a case in the API suite (`crates/solace-api-tests`, root AGENTS §5). The API is Rust (`apps/backend`, plan 001; root AGENTS §3 "Rust backend"): wire types come from `@workspace/api-contracts`, and the known privacy gaps of root AGENTS §2 stay until plan 001 step 7.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

Lists drafts stay local until an explicit catalog search. Sync uses one snapshot; edits compare the opened item version. A frozen shared board is left only after every original and existing copy opens. Pending account deletion blocks app routes except retrying deletion; cleanup resumes in the API each minute.

Event editors share the 1,000-character description and 255-character location limits from `calendar-core` validation; loaded text is never truncated. Event listings are rate-limited per account and measure source rows, relations and metadata in one read-only repeatable-read snapshot before loading content (16 MiB and 10,000 rows), then charge the expanded response separately. Server-fetched feeds retain their organizer and at most 200 participants on every sync.
