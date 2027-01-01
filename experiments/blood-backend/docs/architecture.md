# Architecture

One Blood binary with the process types the Rust API has. It speaks the same HTTP contract, runs on the same PostgreSQL schema and reads the same environment variables.

```
request → http package (event loop, parsing, limits)
        → Worker layer (src/web/server.blood): one of 32 threads, a pooled connection per query or transaction
        → guard, body/query/path validation (derived from the DTOs)
        → module layer (src/modules/<domain>): business rules and SQL
        → Front.finish: security headers, CORS, request id, cookies, log line
```

## Directories

| Path | What |
| --- | --- |
| `src/main.blood` | Commands and process start, shutdown and wiring |
| `src/app.blood` | The module table: which routes exist and which layer answers them |
| `src/worker.blood` | The `notifications` command: its passes, its cleanup and its health port |
| `src/config.blood` | Environment to a checked `Config`; no deployment value has a default in production |
| `src/core/` | Errors, instants, ids, hashing, time zones, shared validation rules |
| `src/web/` | The small framework: `@derive(solace.web.Api)`, request context, answers, origin rules, rate limits, and the harness for whole requests in tests |
| `src/database/` | Migration runner, snapshot helper |
| `src/modules/<domain>/` | `contract.blood` (DTOs and the service with its routes), `service.blood` and siblings (behaviour) |
| `src/integrations/` | Outgoing HTTP with the SSRF guard, Stalwart, S3, OpenPGP |
| `src/recurrence/` | Recurrence rules and their expansion |
| `packages/contract/` | Validation, JSON and OpenAPI from one `@derive(contract.Dto)` |
| `packages/ics/` | Calendar files: parser, feed reader, invitations, export |
| `packages/native/` | The only FFI: Rust crates for what Blood has no library for |
| `migrations/` | The reference's schema as SQL files |
| `tests/parity/` | Equal requests to both backends, compared |
| `tests/integration/` | The server process: start, shutdown, lost connections, limits, live streams, the JMAP relay, both backends on one database |
| `tests/hostile/` | Malformed requests to every route |
| `tests/capabilities.ts` | What a script cannot derive for `docs/compatibility.md` |
| `scripts/` | Every local command, in TypeScript like the rest of the repository |
| `generated/` | OpenAPI document, TypeScript types, inventory, measured results |

## Tests in Blood

`just test` runs three kinds of tests, all beside the code they test:

- **Units** (`*_tests.blood`), with the clock, the random numbers and the outside world replaced through layers.
- **Whole requests** (`*_api_tests.blood`). `src/web/testing_tests.blood` sends a request through the guard, the validation, the handler and a scratch database inside the test, without a network. `Desk.open()` gives a signed-in account with a calendar, `send` a reply whose fields are read by JSON pointer. A request takes about a millisecond, so a test can send eight at the same moment and then check a rule in the database.
- **Random text** (`*_noise_tests.blood`). Each parser of outside input reads thousands of texts made of its own keywords, half characters of other formats and Unicode white space. None may stop the process, and each has a rule to keep, such as "no address survives redaction" or "the relay never leaves the JMAP paths".

A full run ends with `scripts/check-sql.ts`, which lets PostgreSQL prepare every SQL statement found in the sources, so a wrong column name fails even where no test runs the statement.

## An endpoint

The contract file is the single definition. This is all `POST /api/categories` needs besides its SQL:

```blood
@derive(contract.Dto)
@contract.Dto(strict: true)
pub struct CreateCategoryRequest {
    @contract.Dto(rule: solace.schemas.color) pub color: str,
    @contract.Dto(rule: solace.schemas.entity_name) pub encrypted_name: str,
    pub blind_index_tokens: Option<Vec<str>>,
    @contract.Dto(rule: solace.schemas.key_version) pub encryption_key_version: Option<i32>,
}

@derive(solace.web.Api)
pub service Categories {
    @solace.web.post(path: "/api/categories")
    fn create_category(user: solace.web.User, body: CreateCategoryRequest) -> Category fails { solace.AppError, sql.Error }
}
```

Two compile-time derives do the rest:

- `contract.Dto` writes the validator (Zod's messages and issue paths), the JSON encoder and decoder, and the OpenAPI component.
- `solace.web.Api` writes the route registration and the dispatcher. A parameter named `user` makes the route guarded; `path`, `query` and `body` are validated before the handler runs; `cx` gives access to headers and cookies.

So the OpenAPI document cannot drift from the running code, and `just contract-diff` compares it with the reference's.

## Dependency injection

Blood has this in the language. A `service` is an interface, a `layer` implements it, and a function lists what it uses in `needs { … }`. The compiler refuses a call whose services were not provided. `main.blood` provides the machine (clock, random, network), configuration, cookies and hashing; `dispatch` provides the module's own layer per request over the shared connection pool. Tests provide a fixed clock or a test database in the same way. There is no container, no registration at run time and no global state.

## Errors

Every failure is in a function's `fails { … }` set, and the compiler checks that callers handle or pass it on. `solace.AppError` carries status, message and details; `src/web/respond.blood` turns it into the envelope the clients know. SQL errors arrive typed, so a unique violation is matched, not parsed. Internal causes are logged by category and never answered.

## Database

- `pg` and `sql` from Blood's own packages. `sql"… ${x}"` binds every value; there is no way to splice a runtime string, only a constant through `sql.frag`.
- Rows map with `@derive(sql.Row)`. `@derive(sql.Table)` writes the INSERT and lookups of a whole row and is used where a row is written whole (`src/modules/auth/store.blood`). The schema itself stays in SQL files, because the derive knows columns, types, unique and defaults but no foreign keys, partial or composite indexes, enums or triggers. `sql.migrate` applies the files and checks their checksums; the runner around it uses an advisory lock and the reference's rule that only the release step migrates while other processes wait.
- `just schema-diff` proves that both migrators end in the same schema.
- `sql.tx` commits when its block succeeds and rolls back on every failure.

## Concurrency

`http` runs an event loop that parses requests and hands them to a worker pool. A worker handles one request at a time with ordinary blocking calls, so at most 32 requests are in progress at once and up to 512 wait. The reference is asynchronous and can wait on far more. For database work the pool of ten connections is the limit in both. For routes that wait on other servers (mail, link previews) it is a real difference, described in `limitations.md`. More threads are no way out: with 160 the same server answered less than half as many small requests in twice the memory.

`GET /api/health` is answered on the event loop, because a probe that queues behind 32 slow requests gets a healthy process restarted. Every other route needs a worker.

A connection may stay quiet for ten minutes, a request may pause for thirty seconds and an answer may take five minutes to read (`CONNECTION` in `src/main.blood`). The package's own limit of one minute closed connections that a proxy still wanted to use.

A handler answers from memory with two exceptions. The live mail stream hands its connection to a hub (`src/modules/mail/realtime_hub.blood`), so open streams hold no worker and share one watch on Stalwart per mailbox. And the JMAP relay may leave a request in `cx.relay`, and the event loop then passes that answer on chunk by chunk (`http.PipeLane`) without holding a worker. It does so for event sources and for answers over 1 MiB (downloads) or 4 MiB (reads).

`serve`, `jobs` or, without a command, both run in one process. Feed sync, mail monitoring and account deletion each have their own thread and connection from the pool; a failure ends one pass of one job. Several processes may run jobs at once: a feed is claimed, monitoring holds an advisory lock and a deletion holds its account's lock.

`notifications` is a process of its own (`src/worker.blood`, `src/modules/notifications/worker/`): every five seconds one pass claims due reminders and outbox jobs under a lease and sends them by push or mail, and at 17 minutes past the hour the retention rules run.

All requests share two accounts on the mail server, one that sends and one that provisions, and Stalwart allows each 32 calls at once. `Settings.enter` keeps a process to 16 per account, as the reference does, so that a burst queues here and a second process has room. `Settings.begin_relay` does the same for clients' own mail requests, but refuses instead of queueing: they may hold 24 of the 32 workers, so a mail server that stops answering cannot take the rest of the API with it.

SIGTERM stops accepting, finishes requests in flight and gives running jobs ten seconds, then closes the pool. `tests/integration/process.test.ts` checks that for both backends, and `tests/integration/notifications.test.ts` for both notification workers.

## Native code

`packages/native` has one C entry point: an operation name and JSON in, JSON out. Rust panics are caught at the border. It uses the crates and versions of the reference for what Blood lacks: WebAuthn verification, OpenPGP with post-quantum keys, lossy WebP, mark certificates, collation, NFKC and ES256. Everything else, including HTTP, TLS, SQL, JSON, scrypt, HMAC and SHA-2, is Blood.

## Generated and handwritten

Nothing generated is mixed with source: derives expand in the compiler, and `generated/` holds only what a command wrote.
