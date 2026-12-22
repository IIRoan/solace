# Solace

A calendar and mail monorepo: web frontend, native Calendar and Mail apps, API backend, notifications worker, and the Stalwart mail stack.

## Project Structure

- **apps/web** - Next.js frontend with shadcn/ui components
- **apps/backend** - The Rust API (axum + SeaORM) serving `api.solace.onl`; DTOs, the API suite and tooling live in `crates/` and `xtask/` (see [plans/001-rust-backend-migration.md](plans/001-rust-backend-migration.md))
- **apps/native-calendar** - Expo app "Solace Calendar". See [apps/native-calendar/README.md](apps/native-calendar/README.md).
- **apps/native-mail** - Expo app "Solace Mail". See [apps/native-mail/README.md](apps/native-mail/README.md).
- **apps/notifications** - Rust worker for reminder email, APNs push and hourly retention cleanup. See [apps/notifications/README.md](apps/notifications/README.md).
- **apps/stalwart** - Stalwart mail server image, JMAP config plan and production deployment runbook. See [apps/stalwart/README.md](apps/stalwart/README.md).
- **.zeabur** - [Solace project configuration](.zeabur/README.md) for Zeabur OSS
- **e2e** - Native Maestro and web Playwright journeys against a disposable local API, Postgres, Stalwart and S3 mock. See [e2e/README.md](e2e/README.md).
- **packages/calendar-core** - Types, Zod schemas, date and time zone helpers, search and sanitizers shared by web and native
- **packages/calendar-client** - Typed API client and shared query and mutation options
- **packages/api-contracts** - TypeScript wire types generated from the API's OpenAPI document
- **packages/e2ee** - End-to-end encryption primitives
- **packages/calendar-ics** - ICS parsing and recurrence
- **packages/mail-editor** - The compose editor both mail clients share
- **packages/ui** - Shared UI component library
- **packages/design-tokens** - Design tokens for web CSS variables and the native theme
- **packages/native-core** - Code shared by both native apps (auth, E2EE, settings, push, sheets, theme)
- **packages/logger** - Shared logging utilities
- **packages/runtime** - Runtime detection and the trusted-origin policy
- **packages/eslint-config** - ESLint configurations
- **packages/typescript-config** - TypeScript configurations

## Technology Stack

- Frontend: Next.js, React, Tailwind CSS, shadcn/ui; a standalone build on Zeabur OSS
- Backend: Rust (axum, SeaORM) and PostgreSQL on Zeabur OSS
- Notifications: Rust, Stalwart JMAP (noreply identity), APNs
- Mail server: Stalwart on Zeabur OSS, Cloudflare HTTPS, and SMTP through the two Webdock MX hosts
- Authentication: Better Auth's protocol and tables, served by the Rust API, with passkey support
- Database: PostgreSQL; SeaORM migrations in `apps/backend/src/db/migrations`, applied by the release step (`solace-server migrate`)

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for issue types, epics, milestones, pull requests and privacy-safe reports.

Install dependencies for all apps:

```bash
bun install
```

Start all services in development:

```bash
bun run dev
```

Start individual services:

```bash
bun run dev:web
bun run dev:backend
bun run dev:notifications
```

The API (port 4001) and the worker (port 4002) run against local podman services (Postgres 18, a test Stalwart and an S3 mock) and a `solace_test_dev` database that survives restarts; `cargo xtask dev backend` starts the services and creates the database the first time, and `cargo xtask dev notifications` waits for it. `cargo xtask dev demo` then creates a `demo@solace.test` account and prints how to sign in.

Values that differ locally, such as a tunnel's URLs, go in `apps/backend/.env`. The API and the worker both read it on top of the test values, so copy only the lines you change from `apps/backend/.env.example`: its placeholders would replace the test database and Stalwart.

The web app (port 4000) calls the API on port 4001 of its own host. To use another API, set `SOLACE_API_URL` in `apps/web/.env.local` (see `apps/web/.env.local.example`); the web server reads it at runtime, so one build serves any API.

## Testing and TDD

Run the full test suite:

```bash
bun run test
```

Run the API's unit tests, then the black-box API suite against the local test environment:

```bash
bun run test:backend
cargo xtask test-env up && cargo xtask test-env template
cargo test -p solace-api-tests --test api
```

## Database migrations

Migrations are Rust files in `apps/backend/src/db/migrations`, run by SeaORM's migrator under a Postgres advisory lock; `seaql_migrations` records what ran. In production they are the release step: the release controller runs `solace-server migrate` as a Job for each API build, and the API's `serve` and `jobs` processes and the worker's `run` wait until the database has every migration their build knows. Started without a command, as `cargo xtask dev` does, the API and the worker apply pending migrations themselves.

```bash
cargo xtask migrate new add_event_colour   # scaffold and register a migration, then write its `up`
cargo xtask migrate up                     # apply it to the test template
cargo xtask entities                       # regenerate the SeaORM entities from the migrated schema
cargo xtask migrate status                 # applied and pending migrations of a test database
```

`cargo xtask check` fails when the entities differ from the migrations. Never edit a migration that has shipped; add a new one.

## Building

Build all applications:

```bash
bun run build
```

## Mobile Development (Expo React Native)

Mobile ships as two Expo apps that share `packages/native-core`: `apps/native-calendar` (Solace Calendar) and `apps/native-mail` (Solace Mail). Both use the same auth and backend.

Common commands:

```bash
bun run dev:calendar
bun run dev:mail

cd apps/native-calendar   # or apps/native-mail
bun run build:ios
bun run build:android
```

Notes:

- `bun run dev:calendar` and `bun run dev:mail` point the app at a development tunnel: set `CLOUDFLARED_PUBLIC_URL` in the app's `.env` (see its `.env.example`) and start the tunnel with `bun run cloudflared`.
- Backend auth/cors supports extra origins through `TRUSTED_ORIGINS` (see `apps/backend/.env.example`).
- The native apps use secure storage for auth state and the same backend API as the web app.

## License

Solace is free software, licensed under the [GNU Affero General Public License v3.0 only](LICENSE). If you run a modified version as a network service, AGPL section 13 requires you to offer its source code to its users.

The mail image uses Stalwart 1.3.2 with Solace's patches for PostgreSQL subject search and DMARC verification of local submissions. The corresponding source, patches and build recipe accompany the binary in the [stalwart-v1.3.2-solace.1 release](https://github.com/IIRoan/solace/releases/tag/stalwart-v1.3.2-solace.1), distributed under AGPL-3.0-only.

Third-party packages keep their own licenses; `bun run notices` checks that each is AGPL-compatible and regenerates the notices shown at `/licenses` and in each app's Open source licenses page. The Inter font is under the SIL Open Font License (`packages/ui/src/font/inter-font/LICENSE.txt`).
