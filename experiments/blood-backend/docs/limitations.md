# Limitations

What this backend does worse than the reference or not at all, and what Blood 0.0.21 lacks. Everything here was met while building, not read about. The source of Blood's TLS package says "early pre-alpha and unaudited, do not use it in production", and outgoing HTTPS here depends on it.

## One bad request can end the process

This is the most important finding. In Blood a failed `assert`, an index out of range, an arithmetic overflow, a violated `requires` and a cut through the middle of a UTF-8 character all end the **whole process**, in release builds too. Nothing can catch it, and there is no boundary per request or per job. In the reference a panic ends one request: Tokio catches it and the other users notice nothing.

It is easy to write. `text[0..10]` on user input passes the type checker, the linter, every unit test with English text, 604 suite tests and 27,000 random requests, and falls over on one `é`. While building, five such places reached a finished module:

| Request | Signed in? |
| --- | --- |
| `POST /api/auth/sign-in/email` with `"callbackURL": "/é"` | no |
| Any route with an `Authorization` header holding a two-byte character at the seventh byte | no |
| `POST /api/internal/stalwart/webhook` with a non-ASCII subject | signed webhook |
| `GET /api/events?start=123456789é…` | yes |
| An avatar id of 22 bytes with a non-ASCII character | yes |

All five are fixed, all 175 slices in the code were read again, and `just test-hostile` now puts a two-byte character at every position of every text, query value, path segment and header of every route (106,325 requests). Blood tests also feed thousands of random texts to every parser of outside input; they found one more cut that no request could reach. That finds this class of mistake only as far as those requests reach. A supervisor that restarts the process within its start-up time softens the effect, but every open request and stream is lost, and repeating the request keeps the service down.

## Differences from the reference that clients can see

- An encoded slash in a path (`%2F`, `..%2f`) is refused by the HTTP package before any code of ours runs: a plain `400 Bad Request` or 404 without the JSON envelope. One test of the black-box suite fails on this (`mail_jmap::paths_outside_the_jmap_allowlist_never_reach_stalwart`); the request is refused by both.
- An answer without a body still names a content type.
- Search accepts ISO 8601 dates and the forms the clients send. The reference's parser also takes RFC 2822 dates; no client sends them.
- When the database refuses part of a change, nothing of that change is stored, where the reference keeps what it wrote before. Both answer 500. A mailed calendar file is the exception: in both, the events before a refused one stay.
- A download name that ends in a dot or a space is answered with 400, because the HTTP client package refuses to build that URL.
- Two events that start at the same moment have no defined order in either backend. PostgreSQL's plan decides, so they can appear swapped. The same goes for the events saved inside one trash entry, and for which copy a lookup by external id returns when two calendars hold one.

## Behaviour under load

- **32 requests at once.** Handlers are blocking functions on 32 threads, and a request that waits for another server holds its thread. The reference waits on thousands. Measured consequence: with 64 requests to a database that says nothing, every other client waits too, even for answers that need no database. The reference served those others in a millisecond. A mail server that says nothing did the same, and for 12 minutes after everyone had left, because a relayed request may wait two minutes. Mail may now hold only 24 workers, and further mail requests are refused with 503 until one is free, where the reference lets hundreds wait. Only `GET /api/health` is exempt, because it is answered on the event loop, as are live mail streams and large relayed downloads.
- **Work for clients that left is not cancelled.** A handler runs to its end even when nobody waits for the answer. The reference drops the request at once. With 48 clients that hang up on event listings all the time and two cores, other clients got 2 writes a second through, against 45 on the reference, and it took 4.5 seconds after the last one left to work off the rest (`just compare faults --only leave`).
- **A plain 503 when full.** With 512 requests in flight the HTTP package answers `503 Service Unavailable` as text, without the JSON envelope.
- **Request bodies are buffered.** A handler cannot read a body as a stream, so uploads through the JMAP relay are held in memory up to the limit of 4.5 MB. A body above 8 MB gets the package's plain 413.
- **Relayed answers.** Downloads over 1 MiB and JMAP reads over 4 MiB are requested a second time to stream them, and the connection closes afterwards. Forty parallel downloads of 48 MiB took about 152 MB of memory.
- **Sixteen waiting advisory locks.** Mail provisioning takes its locks on a pool of two connections. More than sixteen callers waiting for the same mailbox get 503.
- **One first sync at a time.** The first load of a new calendar feed goes through one worker with a queue of sixteen.
- **Memory needs two settings.** Blood's runtime raises glibc's thresholds for returning memory to 32 and 64 MiB. With large listings one process then grew to 851 MB and stayed there. `MALLOC_TRIM_THRESHOLD_=1000000` and `MALLOC_MMAP_THRESHOLD_=262144` in the environment bring that to 81 MB, and any deployment needs them. Setting them from inside the process does not work, because the runtime does it again later.
- **Stopping cuts a few requests off.** A request that arrives on a connection in use within the last ten milliseconds before SIGTERM may be closed without an answer: between 1 and 64 of 384 in three measurements, against 0 to 5 on the reference. Clients that repeat a request on a closed connection do not notice; a POST is not repeated.
- **Fewer headers, shorter addresses.** The HTTP package refuses a request with about a hundred headers, a header of 100 KB, an address of 60 KB or a blank line before the request. The reference takes them all. No client of Solace comes near.
- S3 requests of one avatar run one after another, not in parallel.

## Not built, mocked or unproven

- Lookups at third parties (IMDb, IGDB, Steam, MyAnimeList, JustWatch, Apple Maps, Riot, BIMI logos) are complete code, tested only against scripted answers. Nothing in this experiment contacts them, so their live behaviour is unproven.
- App mail goes through a real local Stalwart that delivers only to local mailboxes.
- Time zones come from the operating system. The reference embeds its own copy, so a container needs `tzdata`.
- Servers that speak only TLS 1.2 cannot be reached, so a calendar feed or a pasted link on one fails.
- Feeds compressed with Brotli are not read; the client does not offer it.
- The notifications worker was tested against a stand-in for Apple, never against Apple. It differs from the reference in small things: health timestamps have milliseconds and no nanoseconds, a pass that runs longer than 45 seconds starts no new work but its running call is not cancelled, and there is no mode without a command that migrates first.
- Three caches of sixty seconds in mail sync were left out. The answers are the same, with a few more requests to Stalwart.

## What Blood has no library for

These run in Rust behind one C function in `packages/native`, mostly with the crates the reference uses. Together they are the reason that a Blood backend still needs Cargo, a static library of 163 MB (the finished binary is 24 MB) and an `unsafe` border.

| Missing | Used instead |
| --- | --- |
| WebAuthn (passkeys) | `webauthn-rs-core` |
| OpenPGP, ML-KEM and ML-DSA certificates | `pgp` |
| Lossy WebP | `image`, `webp` |
| Mark certificates and SVG rendering of sender logos | the reference's crates |
| Collation like browsers do it | `icu_collator` |
| Unicode NFKC | `unicode-normalization` |
| ES256 signatures | `p256` |
| DNS TXT lookups | the reference's resolver |

Also missing, and written by hand in Blood here: OpenAPI generation, a validation library that reports every issue with its path, an iCalendar parser, a JMAP client, S3 signatures, a rate limiter shared through PostgreSQL. In Rust the first and the S3 part come from crates.

## Language and tools

- Closures cannot be stored in a variable, private methods cannot be called with a dot from another file, and a slice of a parameter must be cloned to be returned.
- The compiler names missing failure types one at a time, so a new `fails` set can take several rounds.
- `http`'s server-sent events helper cannot send the greeting and cache header the contract asks for, so the streams use a lower-level interface.
- The linter's exceptions apply to a whole rule, not to one line. `blood lint --fix` also edits downloaded packages unless it is given files.
- Test results are not cached between runs, because the native library is over the cache's 16 MB limit.
- There is one compiler release at a time, no long-term version, a small standard library that changes with it, and almost no public code to learn from.
