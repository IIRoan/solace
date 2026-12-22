# solace-api-tests

Black-box API suite for the Solace backend (`apps/backend`). Tests only talk HTTP to it and read its database, so they pin down behavior rather than implementation.

## Running

When a pull request changes this crate, the [Rust job](../../.github/workflows/pr-tests.yml) runs `cargo xtask check --skip-mem`. It runs the full API suite in-process twice, once in development mode and once in production mode. Only the memory budget checks are skipped on shared runners.

After an interrupted run, stop all local test and memory-budget runs before using `cargo xtask test-env prune` to remove disconnected scratch databases.

By default the suite starts the server in-process on a fresh clone of the template database:

```sh
cargo xtask test-env up                      # local Postgres 18 + test Stalwart (podman)
cargo xtask test-env template                # solace_test_template with the API's migrations
cargo test -p solace-api-tests --test api
```

Against a backend that is already running on a test database:

```sh
cargo xtask test-env clone solace_test_suite # the database the running backend uses
API_BASE_URL=http://localhost:4101 \
TEST_DATABASE_URL=postgres://solace_test:solace-test-pg@127.0.0.1:55432/solace_test_suite \
  cargo test -p solace-api-tests --test api
```

`TEST_DATABASE_URL` is the backend's own database; tests read it for state checks. Avatar uploads go to the `solace-test-avatars` bucket in the local S3 mock that `test-env up` starts (`TEST_AVATAR_BUCKET*` point elsewhere; the suite hands them to the backend as `AVATAR_BUCKET*`). Every URL, database, bucket and secret goes through `src/guard.rs`, which refuses anything that is not a test resource.

The test Stalwart image installs the same checksummed 1.3.2 binary as production, including the PostgreSQL subject-search and local DMARC patches. Its source and build instructions are linked from `apps/stalwart/tests/SUBJECT-SEARCH.md`. The disposable PostgreSQL regression in `apps/stalwart/tests/probe-subject-search.mts --assert-fixed` complements this suite's proxy coverage. Its provisioning key cache uses `$XDG_DATA_HOME/solace-test-tools` when set, otherwise `$HOME/.local/share/solace-test-tools`; set `XDG_DATA_HOME` to a writable test directory in a restricted environment.

Admin-gate configuration cases always use a single isolated in-process fixture through `TestApp::spawn_with_config`, including when the other cases target `API_BASE_URL`. They require the local template database described above.

## Writing tests

- One module per domain in `tests/api/`, registered in `tests/api/main.rs`. Shared helpers live in `tests/api/helpers.rs`.
- Each test calls `TestApp::spawn()` and creates its own users with `app.user().await`. Tests run in parallel against one backend and one database, so never rely on global state or row counts across users; scope every query by the test's own ids.
- Decode success bodies with `response.dto::<T>()`, using the DTOs in `solace-api-types`. It fails unless the DTO round-trips the exact JSON, so a DTO can't silently drop a field or change `null` into absent. Model absent-or-value as `Option<T>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`, always-present nullable as plain `Option<T>`, and present-but-maybe-null-or-absent as `Option<Option<T>>` with `serde_with::rust::double_option`.
- Errors: `response.expect_error(status, error, message)` checks the `AppError` envelope (`apps/backend/src/error.rs`) and round-trips it through the `ErrorResponse` DTO. Validation errors carry Zod v3's message and `details.issues[].path`; service errors carry `details.field`. The auth guard's 401 and 403 have no `requestId` (`expect_unauthorized`).
- Cover each route for every role that applies:
  - **owner**: response DTO plus database (and `notification_job` outbox) state;
  - **permitted sharee**: an event participant;
  - **revoked sharee**: after the participant is removed;
  - **unrelated user**: their request must not read or change the owner's rows, and the database stays unchanged;
  - **anonymous caller**: `expect_unauthorized`;
  - **forged owner id**: `userId` and similar fields in bodies and queries are rejected (`expect_unknown_field`), and ids in paths that belong to someone else behave as not found.
- Use only reserved test data: `@solace.test` mailboxes, `example.com` or `.invalid` for outside addresses, documentation IP ranges.
- Comments follow the repository rule: one line, only for a non-obvious reason.
