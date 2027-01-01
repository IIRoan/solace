# Rust and Blood compared

What happens when both backends get the same requests, the same faults and the same load. [review.md](review.md) draws the conclusion; this page is the evidence.

Both are release builds of the same product state: the Rust backend at commit `5bb0e34eb` of this repository, and this directory. `master` has moved on since then; nothing here was compared with newer code. Every table comes from a script in `scripts/`, its raw result is in `generated/results/`, and `just compare <name>` measures again. Values are always Rust / Blood.

## In short

| Question | Better | Why |
| --- | --- | --- |
| Same answers and same stored rows? | equal | 89,970 random requests in sequences and 4,222 chosen ones, no unexplained difference |
| Many writers at once | Blood | all 28 rules hold in Blood, 8 break in Rust; they would be as easy to fix there |
| Strictness on the wire | Blood, slightly | 86 of 87 cases as wanted against 84 |
| Small requests per second | Blood, slightly | 1.1 to 1.3 times with the database, 10 to 30 percent less CPU time per request |
| Large listings, recurrence | equal | PostgreSQL and JSON are the work |
| Password hashing | Rust | Blood's scrypt takes 1.5 to 2 times as long |
| Slow neighbours: database, heavy clients | Rust, clearly | 32 threads are 32 waiting requests |
| Clients that hang up | Rust, clearly | dropped work is not finished |
| Overload | neither | Rust queues for seconds, Blood refuses at once |
| One bad request | Rust, clearly | a panic ends one request; in Blood it ends the process |
| Memory | Blood, if two settings are made | half when idle or answering small requests, the same or more after large answers |
| Build and check times | Blood, clearly | 7 s for a release build after an edit against 186 s |
| Amount of code | Blood | half the lines, three quarters of the bytes |
| Maturity of what is underneath | Rust, clearly | audited TLS and cryptography, libraries for everything |

## The same answers

| Check | Compared | Different |
| --- | --- | --- |
| Chosen scenarios (`just test-parity`) | 4,222 answers over 193 operations and 98 scenarios, and every table afterwards | none; two accepted differences are named in its output |
| Random sequences (`just compare differential`) | 89,970 answers over 104 operations in 600 sequences, and 28,312 stored rows | one, explained below; 268 paths that Blood's HTTP package refuses itself are not counted |
| Values (`just compare values`) | 9,015 dates, 855 time zone names, 9,000 recurrence rules, 9,093 calendar files, 9,066 JSON texts; another 20,093 calendar files with other random values | 4 readings, all Cuba |
| The repository's API suite | 585 tests in two modes; 19 more start their own Rust server and cannot judge another | one test, see [limitations.md](limitations.md#differences-from-the-reference-that-clients-can-see) |
| Process tests (start, stop, lost database, live streams, relay, worker) | 37 tests against each | none |
| OpenAPI document | 123 operations, 247 schemas | none |
| Database schema after migrating | 183 objects | none |

A random sequence is one account doing 150 things in a row: creating, moving, splitting and deleting events and series, categories, settings, trash, reminders, imports, subscriptions, lists and keys, almost half of them refused, on purpose. Both backends get the same steps, each on its own database. After every sequence all stored rows are compared, not only the answers.

What had to be taken out before the comparison was fair, because the two servers never agree on it and neither do two runs of one: generated ids, the current time, the order of rows that tie on every sort key, and the order of the events saved inside one trash entry, which neither backend asks the database for. One such case still counts as the single difference above: the search corpus is sorted by the time of the last change, and two events were saved in the same millisecond on one side and not on the other. Repeating that sequence gives equal answers three times out of four.

These sequences and values found what the chosen scenarios had missed. Fixed in Blood on the way: forms of dates with odd fractions and offsets, numbers in JSON beyond 2⁵³ and with exponents, and duplicate keys. A later round with new seeds found three more: white space outside ASCII at the ends of a text, which Blood's `std.text.trim` leaves in place and Rust's `trim` removes, which copy an invitation lookup returns when the same file was imported into two calendars, and an import that ends in the last two hours of the year 9999, which Blood answered with 500 instead of 400. The round after the races found two: a repeating event in the zone `GMT-0` was stored with `Etc/GMT` instead of `UTC`, and a calendar file with a zero byte in one title lost the events before it, a side effect of the new transactions. One difference stays: the calendar history of Cuba differs between the operating system's time zone data, which Blood reads, and the copy inside the reference.

## Many writers at once

Each race sends 24 requests at the same moment, ten rounds per race, and then checks a rule in the database.

| Race | What must hold | Rust | Blood |
| --- | --- | ---: | ---: |
| A category renamed and recoloured at once | every accepted edit is kept | 10/10 | 10/10 |
| A calendar renamed, recoloured and hidden at once | every accepted edit is kept | 10/10 | 10/10 |
| A feed paused, slowed down and resealed at once | every accepted edit is kept | 10/10 | 10/10 |
| An event moved in time, recoloured and given a reminder at once | every accepted edit is kept | 10/10 | 10/10 |
| An event with a reminder moved from many devices | one reminder is left, and it fits the event | 9/10 | 10/10 |
| One mailed invitation opened on many devices | one copy in one hidden calendar | 0/10 | 10/10 |
| An invitation accepted and declined at once | it is shown and accepted, or hidden, empty and declined | 0/10 | 10/10 |
| Settings changed in four places at once | every accepted edit is kept | 10/10 | 10/10 |
| The last calendars deleted at once | one calendar stays, and it is the default | 0/10 | 10/10 |
| Sealed settings, all from the same copy | one write wins and the rest hear 409 | 10/10 | 10/10 |
| One event id created many times | one row, and no server error | 10/10 | 10/10 |
| Default calendars seeded many times | one set of defaults | 10/10 | 10/10 |
| Several calendars made the default | exactly one default remains | 0/10 | 10/10 |
| One idea changed from the same version | one change wins | 10/10 | 10/10 |
| One list invitation accepted by two people | one of them joins, and the list has two members | 10/10 | 10/10 |
| One trashed event restored many times | it comes back once and leaves the trash | 10/10 | 10/10 |
| An event deleted while it is edited | it is in one place, the calendar or the trash | 10/10 | 10/10 |
| A calendar deleted while events are added | no event is left without its calendar, and no server error | 10/10 | 10/10 |
| A category deleted while events take it | no event names a category that is gone, and no server error | 8/10 | 10/10 |
| Calendars deleted one by one while events land in them | every request is answered, never with a server error | 5/10 | 10/10 |
| A series split at the same occurrence | the occurrence exists once | 0/10 | 10/10 |
| A first password envelope stored many times | one is stored, and everyone is told which | 10/10 | 10/10 |
| A password changed from two devices | one change wins, and its password signs in | 10/10 | 10/10 |
| A recovery kit used many times | it works once | 10/10 | 10/10 |
| Mail trust written from the same copy | one directory wins, with only its record | 10/10 | 10/10 |
| One push token registered by two accounts | it belongs to one of them | 10/10 | 10/10 |
| A limit of sixty a minute hit by ninety at once | exactly sixty pass | 10/10 | 10/10 |
| An account deleted while it writes | nothing of it stays | 10/10 | 10/10 |

The port kept the reference's transactions at first and broke rules in the same way, and it lost edits of its own (below). Blood now holds all of them. Eight are broken in the reference. They are bugs of the product and not of a language:

- **One mailed invitation opened on many devices** is stored once per device, each copy in a hidden calendar of its own. The import looks for a copy and stores one in separate steps, without a lock.
- **An invitation accepted and declined at once** ends as half of each answer, for example declined but still in the visible calendar. The answer is written in several steps outside one transaction.
- **An event with a reminder, moved from many devices** can keep a reminder that belongs to an earlier time: in 5 of 10 rounds in one run and 1 of 10 in another. Setting reminders reads the event before its transaction starts.
- **The last calendars deleted at once** can leave an account without any calendar, and some requests answer 500.
- **Several calendars made the default** at once can leave two to four defaults, and some requests answer 500 from a deadlock.
- **A series split at the same occurrence** by several requests creates the occurrence several times. Splitting locks the series, but reads it before the lock and does not look again whether it was split meanwhile.
- **A category or calendar deleted while events take it** can answer 500 from a foreign key. The data stays correct.

What fixed them in Blood is the same each time: one transaction for everything a request changes, a lock on the account or the event taken first and always in the same order, and mail sent only after the commit. For one client alone nothing changes: the comparisons above ran on the same build.

One case is odd in both and left as it is: splitting a series at a day after its end answers 200, but the new half has no occurrence and never shows.

Neither compiler finds these. Both languages make data races in memory impossible and say nothing about races between transactions.

## On the wire

87 raw requests over TCP: message framing, chunks, header lines, request lines, pipelining, half-closed connections (`just compare wire`). After all of them both servers still answer.

- Both close the connection on every ambiguous framing: two lengths, a length beside chunks, a sign or space in a length, a line feed alone in chunks.
- Blood's HTTP package follows the specification more closely: it refuses a request without `Host`, with two, or with a path in it. hyper leaves that to the application.
- Blood says nothing to `HTTP/0.9`, where a refusal would be right.
- Blood has tighter limits: 99 headers, a header of 100 KB and an address of 60 KB are refused there and accepted by the reference.

## Defences

- Fifty spellings of addresses inside the network (decimal, octal, hexadecimal, IPv6 with an IPv4 address inside, full-width digits, credentials before the host) as a link to preview: all refused, with the same answers, and a listener on the machine was never reached (`just compare defences`).
- A refused sign-in takes the same time for an address with an account as for one without: 69 and 70 ms in Rust, 104 and 105 in Blood, over 100 attempts each.
- Both binaries are position-independent, with read-only relocations and a non-executable stack.
- The Rust code of the reference forbids `unsafe`. Blood needs eight `unsafe` blocks, all at the border to its Rust library.
- Panics: `just test-hostile` sends 106,325 malformed requests, and neither process ends. In Rust one that did panic would cost one request, in Blood the process. That difference weighs more than every other line on this page.

## When something breaks

Two cores and 1 GB for each server, one after the other (`just compare faults`).

| Situation | Rust | Blood |
| --- | --- | --- |
| Database 4 ms away, 128 clients | 318 requests/s | 674 requests/s |
| … another client that needs no database, p50 | 0.4 ms | 132 ms |
| Database 20 ms away | 99 requests/s | 179 requests/s |
| … another client that needs no database, p50 | 0.4 ms | 615 ms |
| Database silent for 4 s: slowest answer to others | 1 ms | none for 4 s |
| … first good answer after it | 15 ms | 21 ms |
| Database gone for 4 s | 503 at once, good again after 32 ms | 503 at once, good again after 237 ms |
| Mail server silent, 200 requests waiting: others, p99 | 2.4 ms | 2.9 ms, since mail has a limit of its own |
| Health probe in all of these | at most 14 ms | at most 95 ms |
| 48 clients that keep hanging up on listings: writes of others | 45/s | 2/s |
| … others are served again after they stop | at once | after 4.5 s |
| 4,000 idle connections | served, 48 → 126 MB | served, 45 → 47 MB |
| A client that reads 16 MB at 400 KB/s | complete | complete |
| A connection used again after 75 s | works | works |
| Six stops under 64 clients | exit 0 within 203 ms, 5 of 384 cut off | exit 0 within 73 ms, 10 of 384 cut off |
| Least memory that survives 64 clients | 24 MB | 16 MB |

- Both make the same number of round trips to the database, give or take two: 1 for the session, 3 for calendars, 12 for a month of events. Blood gets more out of a distant database because sqlx, in the reference, sends a ping whenever a connection returns to its pool: a round trip that no request waits for, but during which the connection serves nobody.
- **Blocking threads are the real design difference.** 32 waiting requests are the end for a Blood process. Each kind of waiting therefore needs a limit of its own, and one that nobody thought of takes everything down; the limit for mail exists only because this test showed 12 minutes without service. In the reference a slow neighbour costs memory and nothing else. More threads do not help: 160 halve the number of small requests per second and double the memory.
- How many requests a stop cuts off changes from one measurement to the next: 0 to 5 of 384 in Rust and 1 to 64 in Blood, over three. Each had arrived at most 12 ms before the signal, on a connection already in use. A load balancer that takes the server out first hides it; a rolling release without that shows a few errors.

## Under load

Two cores and 1 GB each, one after the other. The request is the list of calendars, which takes a session lookup and two more queries (`just compare shapes`).

| Load | Requests/s | p50 ms | p99 ms | Memory MB |
| --- | ---: | ---: | ---: | ---: |
| 1 client | 2,711 / 3,287 | 0.3 / 0.3 | 0.7 / 0.7 | 66.4 / 22.8 |
| 4 clients | 7,376 / 8,629 | 0.5 / 0.4 | 0.8 / 0.9 | 65.3 / 22.9 |
| 16 clients | 7,786 / 9,664 | 2 / 1.5 | 2.9 / 4.2 | 33.9 / 22.9 |
| 64 clients | 7,674 / 7,721 | 8.5 / 7.8 | 10.9 / 17.3 | 36.4 / 23.3 |
| 256 clients | 7,157 / 7,450 | 35.8 / 34.2 | 43.1 / 52.9 | 51.9 / 24.7 |
| 512 clients | 7,295 / 7,685 | 69.9 / 67.1 | 83.7 / 102.6 | 74.5 / 26.5 |
| 1,500 requests arriving a second | 1,499 / 1,499 | 0.5 / 0.4 | 1.5 / 1.6 | – |
| 3,000 requests arriving a second | 2,997 / 2,997 | 0.5 / 0.4 | 1.7 / 1.8 | – |
| 4,500 requests arriving a second | 4,496 / 4,497 | 0.6 / 0.5 | 5.9 / 1.7 | – |
| 6,000 requests arriving a second | 5,995 / 5,994 | 0.7 / 0.6 | 5.7 / 2.3 | – |

- Up to 16 clients Blood answers about a fifth more. From 64 on both give about the same.
- In a queue Blood's slowest answers are slower: its p99 is 20 to 60 percent higher from 16 clients on.
- Requests that arrive at a fixed rate, as real traffic does, make no difference up to 6,000 a second, the most that was tried.
- Beside 32 clients that ask for whole months, a light request takes 8 ms at worst (p99) in Rust and 25 ms in Blood: threads that serialise large answers do not make room.
- Overload with 1,024 and 4,000 clients: the reference answers all of them, 4,200 and 5,300 a second, but the slowest percent waits 1.3 and 3.2 seconds and memory rises to 302 MB. Blood refuses what exceeds 512 requests in flight with 503 at once, gives 6,000 and 4,800 good answers a second and stays at 32 MB.

## Large accounts

| Events in the account | One listing of all, ms | Its size | A page of 200, ms | `upgrades`, ms | Eight at once, p50 ms | Peak memory, MB |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200 | 6.5 / 7.9 | 0.3 MB | 3.3 / 4.1 | 3.2 / 1.4 | 20.5 / 21.5 | 74 / 55 |
| 1,000 | 28.4 / 27.8 | 1.7 MB | 4.3 / 3.8 | 3.3 / 1.8 | 92.6 / 102.5 | 74 / 103 |
| 5,000 | 152.9 / 157.4 | 8.6 MB | 4.2 / 6.1 | 2.9 / 2.8 | 387 / 479 | 264 / 240 |
| 9,000 | 263.9 / 332 | 15.4 MB | 5.2 / 11.1 | 3.6 / 5.9 | 751 / 868 | 366 / 395 |

This is where the deep tests paid off for Blood: its listing of 5,000 events first took three times as long as the reference's, because timestamps from the database went through the parser for user input. Reading them by position brought them level, up to the largest account, where the reference is a fifth faster.

## What one request costs

109 operations with one client, one request after another (`just compare costs`; each operation is in `generated/results/costs.json`).

| | Rust | Blood |
| --- | ---: | ---: |
| Time of the median operation | 3.3 ms | 2.5 ms |
| Faster in | 28 | 81 |
| SQL statements of all operations together | 686 | 680 |
| Verifying a password | 77 ms | 155 ms |
| Changing a password | 205 ms | 538 ms |
| Uploading a picture | 23 ms | 32 ms |

- Both ask the database the same: 91 operations send the same number of statements, 11 send fewer in Blood and 7 send more. The largest differences are three statements, in deleting an account and restoring an event. Time inside PostgreSQL is about equal, so what Blood wins it wins outside the database.
- Everything that hashes a password is slower. Blood's scrypt takes 1.5 to 2 times as long with the same parameters, and a hash that is slow for the server is not stronger for it.

## Memory

Resident memory of the server in MB, at two cores and 1 GB.

| Situation | Rust | Blood |
| --- | ---: | ---: |
| After the start | 29 | 13 |
| 512 clients with small requests | 75 | 27 |
| 4,000 idle connections | 126 | 47 |
| 4,000 busy clients | 302 | 32 |
| After every request of the benchmark | 54 | 60 |
| Highest during it | 58 | 86 |
| Eight listings of 9,000 events at once | 366 | 395 |
| … five seconds later | 84 | 167 |
| A mix of requests for two minutes | 32–61 | 22–80 |

- The reference pays per connection and per waiting request, Blood per thread and per large answer.
- Blood's numbers hold only with two allocator settings (see [limitations.md](limitations.md#behaviour-under-load)). Without them the large listings left it at 851 MB. The reference uses jemalloc, configured in its Dockerfile, and needs nothing else.
- Two minutes of mixed requests show no steady growth in either. That is too short to exclude a small leak.

## The code

The same behaviour, module by module, in lines without tests:

| Module | Rust | Blood | Blood / Rust |
| --- | ---: | ---: | ---: |
| mail | 8,587 | 2,671 | 0.31 |
| events | 4,319 | 1,527 | 0.35 |
| auth | 3,664 | 1,740 | 0.47 |
| lists | 3,079 | 1,922 | 0.62 |
| subscriptions | 2,363 | 906 | 0.38 |
| e2ee | 2,176 | 864 | 0.40 |
| invitations | 1,076 | 627 | 0.58 |
| notifications | 918 | 1,289 | 1.40 |
| recurring | 862 | 382 | 0.44 |
| profiles | 727 | 194 | 0.27 |
| account | 600 | 195 | 0.33 |
| calendars | 592 | 228 | 0.39 |
| riftbound | 553 | 254 | 0.46 |
| invites | 442 | 178 | 0.40 |
| settings | 433 | 224 | 0.52 |
| email | 367 | 386 | 1.05 |
| categories | 326 | 104 | 0.32 |
| health | 166 | 85 | 0.51 |
| **Together** | 31,250 | 13,776 | 0.44 |

- The largest savings are where the reference describes the same thing several times: a DTO with serde and utoipa attributes, a schema for the Zod port, a handler that extracts, and a mapping from entity to DTO. In Blood one struct and one service declaration produce all of them.
- Notifications and mail templates are the exceptions. The Blood module holds the notifications worker, which the reference keeps in another crate of 2,491 lines; without it the module has 439 lines.
- Blood's lines are longer. In bytes these modules are 682 KB against 918 KB, so the saving is a quarter and not half.
- Shared parts are outside the table on both sides: HTTP and validation layers, recurrence, calendar files and Stalwart. All in all it is 46,800 lines of Rust (1.3 MB) against 21,900 lines of Blood (1.0 MB), 820 of Rust and 800 of SQL.
- The largest hand-written Blood file has 448 lines.

## What these tests changed in Blood

All of this passed 604 suite tests and 4,222 compared answers first.

| Found by | Problem | Now |
| --- | --- | --- |
| faults | The health probe waited behind 32 slow requests, so a platform would have restarted a healthy process | answered on the event loop |
| faults | A connection was closed after one quiet minute, while proxies reuse them later; a phone had 30 seconds to read an answer | ten minutes and five minutes |
| faults | 200 requests to a mail server that says nothing kept every worker busy, and went on doing so for 699 seconds after their clients had left: up to two minutes for each round of 32 | mail holds at most 24 of the 32 workers and the rest hears 503 at once; others are answered within 3 ms all the time |
| shapes | Memory grew to 851 MB with large listings | two allocator settings, 81 MB |
| shapes | Large listings two to three times as slow as the reference | timestamps read by position |
| the suite on an overloaded machine | Two servers that share the sending account could exceed what the mail server allows it: 10 of 800 invitation replies were lost, none in the reference | at most 16 calls at once per server, as in the reference; 800 of 800 |
| values, differential | Rare forms of dates and JSON numbers read differently | read alike |
| reading both side by side, then races | Changing a category or calendar wrote the whole row back, so of two edits at the same moment one was lost, where Rust kept both | only the sent fields are written, 10 of 10 rounds keep every edit |
| races, Blood tests | With the transactions of the reference, invitations were stored twice, reminders stayed at an old time and series split twice | one transaction and one lock order, all 28 rules hold |
| Blood tests | A feed deleted while it synced could end in a deadlock, or answer 500 | the calendar is locked first; "Subscription not found" |
| random text in Blood tests | A token written right against an address stayed readable in a log line | links and tokens are hidden before addresses |
| benchmark | A limit of 1,024 connections of our own | the package's 10,000 |

## What they say about the Rust backend

- The eight races above deserve a lock or a second look. Two of them happen in ordinary use: the same invitation opened on a phone and a laptop, and an event moved while its reminder is changed.
- Under overload the reference would do better to refuse early than to let everyone wait for three seconds.
- Nothing else in this comparison asks for a change of it.

## What this cannot say

- It is one workstation with other programs running. Every run waited for a moment with four fifths of the processors idle, and still differences under 20 percent mean little. Nothing here ran for days.
- Nobody has used this port. Tests that compare against a reference find differences and no shared mistakes, except where a rule was checked in the database.
- Third parties were never contacted, so their failures are only simulated.
