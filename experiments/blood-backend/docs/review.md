# Review

An independent report on a complete second implementation of `apps/backend` in Blood 0.0.21. Everything lives in `experiments/blood-backend/`; no other file changed. [comparison.md](comparison.md) holds the evidence from the deeper tests.

## Answer

**Keep Rust.** Blood can do the job: the whole backend exists, and clients cannot tell it from the reference on 4,222 of 4,222 compared answers. It is somewhat faster on small requests, needs less code and builds in a fraction of the time. But:

- One malformed request can end the whole process, and no test or check rules that out for good.
- 32 blocking threads carry all requests. When the database stops answering, everyone else waits too, where the reference keeps answering in milliseconds. The mail server had the same effect until mail got a limit of its own.
- Work for clients that left is not cancelled. 48 clients that keep hanging up leave the others 2 writes a second, against 45 in Rust.
- Its TLS is unaudited and calls itself unfit for production.
- Passkeys, OpenPGP and pictures still need Rust behind FFI.

## What was built

- Every one of the 123 documented operations and the 29 undocumented routes (sign-in, passkeys, the JMAP relay, `security.txt`), with real PostgreSQL persistence. Statuses per route are in [compatibility.md](compatibility.md).
- An OpenAPI document generated from the Blood types that equals `packages/api-contracts/openapi.json`: 123 of 123 operations, 247 of 247 schemas, and identical TypeScript types.
- The background jobs (feed sync, mail monitoring, account deletion) and the notifications worker (reminder mail, Apple push, retention).
- The same database schema through Blood's own migrator (`just schema-diff`). Both backends ran at the same time on one database and accepted each other's sessions, password hashes and preview credentials.

## What was tested

Everything ran on one machine against local containers with synthetic data.

| Check | Result |
| --- | --- |
| Blood tests: units, random input, and whole requests against a database | 374 of 374 |
| Every SQL statement in the code prepared against the migrated schema | 317 fit, 0 do not; 23 are put together at run time and left to the tests |
| Unit tests of the Rust library behind the FFI border | 17 of 17 |
| The repository's black-box API suite, unchanged, development mode | 584 of the 585 tests that can judge an external server |
| The same with production settings, still on this machine | 584 of 585 |
| Chosen requests to both backends, answers and stored rows compared | 4,222 of 4,222 answers identical, 0 tables differ |
| Random sequences of requests to both, compared in the same way | 89,969 of 89,970 answers identical, 0 tables differ; the other one depends on whether two events are saved in the same millisecond |
| Readings of dates, zones, rules, calendar files and JSON | 37,025 of 37,029 equal, the other four are Cuba's time zone data |
| Many requests at the same moment, 28 races, ten rounds each | Blood holds all 28 rules, Rust 20 |
| Unusual HTTP over raw TCP | 86 of 87 cases as strict as wanted, Rust 84 |
| Server process tests (start, shutdown, lost database, aborted clients, live streams, relay, shared database, notifications worker) | 37 of 37 on both backends |
| Hostile requests: random bodies, a two-byte character at every position, malformed HTTP | 106,325 and more random ones, the process survived all of them |

- The one failing suite test sends `..%2f` through the JMAP relay. Blood's HTTP package refuses it with a plain `400 Bad Request` before our code runs, and the test wants the JSON envelope.
- 19 of the 604 suite tests start the Rust API inside the test itself, so they cannot judge any other server. The Rust reference does not pass them on this setup either. Everything else passes on it, so 585 is the full score.
- Two differences between the answers are accepted by the comparison and named in its output; [limitations.md](limitations.md) explains them.

## Mocked or unproven

Eight operations need third parties (IMDb, Steam, IGDB, Apple Maps, JustWatch, Riot, BIMI). Their code is complete and tested against scripted answers; no request ever left the machine. App mail goes through a real local Stalwart. Apple push runs over real HTTP/2 and TLS against a stand-in on this machine; Apple itself was never contacted, so delivery to a device is unproven.

## Performance

Release builds under equal limits, alternating runs, medians. Every number and the method are in [benchmarks.md](benchmarks.md).

| At 2 vCPU and 1 GB | Rust | Blood |
| --- | ---: | ---: |
| Health, requests per second | 44,004 | 77,457 |
| One session lookup | 16,961 | 22,145 |
| Categories (several reads) | 5,289 | 5,877 |
| Insert of a category | 6,920 | 8,237 |
| 200 events | 334 | 324 |
| 20 series over 90 days | 206 | 168 |
| 256 connections, session lookup | 11,191 | 14,041 |
| Memory idle / after load | 29 / 54 MB | 13 / 60 MB |
| Start to first answer | 52 ms | 26 ms |
| Binary | 53 MB | 24 MB |

- Blood wins where the framework is most of the work (1.4 to 1.8 times), a little where a request reads or writes a few rows (1.1 to 1.3 times), and ties or loses on large listings and recurrence. For Solace's traffic either is far more than enough.
- Differences under about 20% mean little: this is a workstation, and single runs vary by that much.
- Two minutes of mixed requests keep Rust between 32 and 61 MB and Blood between 22 and 80, with two allocator settings that Blood needs. Without them it went to 851 MB after large listings. Two minutes are too short to exclude a small leak.
- What happens beside these quiet conditions (slow and lost servers, overload, hanging up, growing accounts) is in [comparison.md](comparison.md), and there the reference is ahead.

## Developer experience

| | Rust | Blood |
| --- | ---: | ---: |
| Handwritten code without tests | 46,800 lines, 1.3 MB | 21,800 lines, 1.0 MB, plus 820 lines of Rust and 800 of SQL |
| Generated code in the sources | 1,800 lines of entities | none |
| Source files | 230 | 217 |
| Unit test code | 10,800 lines | 6,200 lines |
| Dependencies | 449 crates | 15 packages, plus 325 crates behind FFI |
| Type check, clean / after an edit | 202 s / 11 s | 17 s / 0.2 s |
| Development build, clean / after an edit | 271 s / 26 s | 38 s / 9 s |
| Release build, clean / after an edit | 438 s / 186 s | 84 s / 7 s, plus 152 s once for the Rust library |
| Unit tests | not timed | 45 s, with database tests |
| Documented operations, equal contract | 123 | 123 |

What was good:

- **Effects in the type system.** Every function names what it may do (`needs`) and how it may fail (`fails`), and the compiler checks both. Dependency injection, test clocks and database transactions come from that without a framework. It is the best idea in the language and it held up in 21,800 lines.
- **Compile-time derives.** One type gives validation with Zod's messages, JSON and OpenAPI. In Rust this takes serde, utoipa and a hand-written Zod port that a separate test keeps in step.
- **Fast feedback.** A type check of everything takes 0.2 seconds after an edit, a release build 7. This is the largest practical difference to Rust, where the same release build takes three minutes.
- **Batteries.** HTTP server, client, TLS, PostgreSQL, pooling and migrations come from the language's own repository in 15 packages.

What was bad:

- **Traps end the process.** See [limitations.md](limitations.md#one-bad-request-can-end-the-process). Five of these reached code that all other checks called finished, and two of them needed no sign-in.
- **The compiler refuses a lot, one thing at a time.** Over the whole port it refused code more than 500 times. Most often: unknown names (81), type mismatches (72), method calls it could not resolve (71) and views that outlive their owner (50). Messages are precise and usually name the fix, but missing failure types come one per run.
- **Nothing to look up.** No community, few examples, and syntax that a language model invents if it is not made to compile every idea. The package sources are the documentation.
- **Rust does not go away.** Passkeys, OpenPGP, WebP, collation and ES256 come from 325 crates behind FFI, against 449 for the whole Rust server. So the supply chain hardly shrinks, and there are two toolchains to keep.

## Decisions to look at

1. **Contract first.** Each module's `contract.blood` is the only definition of a route. `src/web/api_derive.blood` and `packages/contract` are the framework behind it, about 1,700 lines, and the part with most of the cleverness.
2. **One C function to Rust** (`packages/native`): an operation name and bytes in, bytes out, panics caught. Simple to audit, but every call copies its data.
3. **Blocking workers.** 32 threads, with event streams and large downloads handed to the event loop. Blood runs tasks on operating system threads and has no async functions, so thousands of waiting requests would need another design.
4. **Schema in SQL files**, not in `@derive(sql.Table)`, because the derive cannot express foreign keys, partial indexes or triggers.
5. **Bug-for-bug where clients can see it.** Where the reference is odd (sort orders, message texts, time zone names from Bun), the port copies it and does not improve it.

## Files to read first

1. `src/modules/categories/contract.blood` and `service.blood`: a whole small module.
2. `src/app.blood`: every module in one table.
3. `src/modules/events/listing.blood`: recurrence, limits and a snapshot transaction.
4. `src/modules/auth/pipeline.blood` and `guard.blood`: sessions and step-up.
5. `src/web/server.blood` and `src/main.blood`: the process.
6. `src/integrations/fetch.blood`: the guard for user-supplied URLs.
7. `packages/native/rust/src/lib.rs`: the border to Rust.
8. `tests/hostile/requests.test.ts` and `tests/parity/`: how the claims above were tested.

## Run it

```sh
just setup && just up && just seed    # seed prints a session cookie
just dev                              # http://localhost:16001
```

```sh
curl -s localhost:16001/api/health
curl -s "localhost:16001/api/events?start=2026-03-01T00:00:00.000Z&end=2026-03-31T00:00:00.000Z" \
  -H "cookie: <printed by just seed>" -H 'x-solace-encryption-version: 2' -H 'x-solace-account-key-version: 2'
```

`just --list` shows the rest; [README.md](../README.md) says what each check does.

## Worth taking to the Rust backend

Found by sending the same requests to both backends; none of it is a security problem.

- The eight races in [comparison.md](comparison.md#many-writers-at-once). The first to fix is the import of a mailed invitation, which stores one copy per device that opens it at the same moment; then the answer to an invitation, the reminders of a moved event, and deleting the last calendars.

- A zero byte in an id or a query (`%00`) answers 500 on at least 15 routes, because PostgreSQL refuses it. A 400 or 404 would be right. It leaks nothing, but it is noise in the error log that anyone can cause.
- `GET /api/events/search` with an unreadable date answers 500 instead of 400.
- Reading settings while another request resets them can answer 500: `get_or_create` finds the row, or inserts nothing because it exists, and the reset removes it before the next read. An upsert that returns the row closes the gap.
- When two sign-ups with the same address arrive at the same moment, the loser gets 500 instead of the "already exists" answer.
- Events that start at the same moment have no defined order in a listing. An `id` as second sort key would settle it.
- `tests/hostile` runs against Rust too (`just test-hostile rust`) and would fit in the repository's own suite, as would the comparison of every validator with generated requests.

## If you want to go on

Not recommended now. Look again when Blood can contain a trap to one request, has had its TLS and cryptography audited, and has a release that promises compatibility. Until then this directory is a good test: it can be rebuilt with a newer compiler and checked in about fifteen minutes.
