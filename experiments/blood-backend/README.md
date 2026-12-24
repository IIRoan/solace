# Solace API in Blood (experiment)

A second implementation of `apps/backend` in the [Blood](https://github.com/anomalyco/blood) language, to judge whether Blood is a viable alternative to Rust for Solace. It serves the same HTTP contract on the same PostgreSQL schema. The Rust backend stays the source of truth; nothing outside this directory changed.

It was built against and compared with the Rust backend at commit `5bb0e34eb`. Later changes to the API are not followed, so on a newer checkout `just contract-diff`, `just schema-diff`, the suite and the comparisons report those changes as differences.

Start with [docs/review.md](docs/review.md) for the outcome and [docs/comparison.md](docs/comparison.md) for Rust and Blood under the same requests, faults and load, then [docs/compatibility.md](docs/compatibility.md), [docs/benchmarks.md](docs/benchmarks.md), [docs/limitations.md](docs/limitations.md) and [docs/architecture.md](docs/architecture.md).

## Requirements

Linux x86_64, `just`, `bun`, `podman`, `cargo` and `clang`, and `bun install` in the repository root for the TypeScript check in `just lint`. The Blood compiler (0.0.21, checked by SHA-256), the load generator and every cache go into `.local/`, which Git ignores. Nothing is installed globally.

## Run it

```sh
just setup     # compiler, Rust reference with its API suite, load generator (long the first time)
just up        # PostgreSQL 56432, Stalwart 58180, S3 mock 59100, all on localhost
just seed      # migrate, then two synthetic accounts; prints a session cookie
just dev       # http://localhost:16001
just down      # stops this experiment's containers; `just down --volumes` drops its data too
```

```sh
curl -s localhost:16001/api/health
curl -s localhost:16001/api/categories -H "cookie: <printed by just seed>" \
  -H 'x-solace-encryption-version: 2' -H 'x-solace-account-key-version: 2'
```

The server needs two settings that no other Solace service has: `MALLOC_TRIM_THRESHOLD_=1000000` and `MALLOC_MMAP_THRESHOLD_=262144`. Without them Blood's runtime keeps freed memory. `just dev` and every script set them.

The binary has the reference's process types: `serve`, `jobs`, `notifications` (reminder mail, Apple push and retention, `apps/notifications` in the reference) and `migrate`.

## Check it

| Command | What |
| --- | --- |
| `just check`, `just lint` | Type check and lint, of the TypeScript scripts too |
| `just test`, `just test-native` | Blood tests: units, random input, and whole requests against a scratch database, then every SQL statement against the schema; unit tests of the Rust library behind the FFI border. Needs `just up` |
| `just test-process` | Start, shutdown, aborted clients, lost connections, limits, live streams, the JMAP relay, both backends on one database, and the notifications worker against a stand-in for Apple (needs `pasta`, `bwrap` and `openssl`) |
| `just test-hostile` | Over 100,000 malformed requests; `just test-hostile rust` sends them to the reference |
| `just test-integration [filter]` | The repository's black-box API suite, unchanged, in development and production mode |
| `just test-parity [scenario]` | Equal requests to Rust and Blood, compared answer by answer and row by row |
| `just compare differential --seed 1 --sequences 200` | Random sequences of requests to both, answers and stored rows compared |
| `just compare values` | Thousands of dates, zones, recurrence rules, calendar files and JSON texts, and what each backend understood |
| `just compare races` | Many requests at the same moment, then a rule checked in the database |
| `just compare wire` | Malformed and unusual HTTP over raw TCP |
| `just compare defences` | Links to addresses inside the network, and the time of a refused sign-in |
| `just compare faults`, `just compare shapes` | Slow, silent and lost servers around the backend, overload, stops and little memory; growing load and growing accounts |
| `just compare costs` | Time, SQL statements and database time of each operation for one client |
| `just contract-diff` | The generated OpenAPI document against `packages/api-contracts/openapi.json` |
| `just schema-diff` | The schema both migrators produce |
| `just benchmark --profile 2x1g` | Both release builds under equal limits; also `1x512m`, `2x4g`, `4x4g`, `--sustained 60` |
| `just benchmark-report`, `just compatibility` | Regenerate `docs/benchmarks.md` and `docs/compatibility.md` from the saved results |

All data, accounts and credentials here are synthetic and exist only in this experiment's own containers.
