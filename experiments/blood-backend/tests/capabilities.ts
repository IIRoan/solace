// Facts a script cannot derive: where a route's success path meets an outside service, and how each capability is built. `scripts/compatibility.ts` joins them with the measured results.

const SCRIPTED = "Success path tested only with scripted answers of the third party in Blood tests"

/** Operations whose successful answer needs a third party that this experiment never contacts. */
export const MOCKED: Record<string, string> = {
  previewListLink: `${SCRIPTED} (web pages, IMDb, IGDB, Wikidata)`,
  searchListTitles: `${SCRIPTED} (IMDb, MyAnimeList, Steam, IGDB)`,
  searchListPlaces: `${SCRIPTED} (Apple Maps); without a key both answer 503`,
  getListPlaceMap: `${SCRIPTED} (Apple Maps); without a key both answer 503`,
  listWhereToWatch: `${SCRIPTED} (JustWatch)`,
  resolveRiftboundStore: `${SCRIPTED} (Riot)`,
  listRiftboundEvents: `${SCRIPTED} (Riot)`,
  getMailSenderLogo: "DNS and the logo host are never contacted; certificate chain, logo extraction and rendering are tested with a fixture",
}

/** Operations that miss behaviour of the reference, with what is missing. */
export const PARTIAL: Record<string, string> = {
  "ANY /api/mail/jmap/jmap/{*rest}": "Works, but an encoded slash (`..%2f`) is refused by the HTTP package with a plain 400 instead of the error envelope",
}

export interface Capability {
  name: string
  built: "Blood" | "Blood package" | "Rust behind FFI" | "PostgreSQL" | "Not built"
  status: "Works" | "Works, with limits" | "Mocked" | "Not implemented"
  how: string
}

export const CAPABILITIES: Capability[] = [
  { name: "HTTP server, routing, limits, graceful stop", built: "Blood package", status: "Works, with limits", how: "`http` for the protocol, `src/web` for routes, guards, headers, CORS and errors. 32 blocking workers instead of async tasks" },
  { name: "Validation, JSON and OpenAPI", built: "Blood", status: "Works", how: "One `@derive(contract.Dto)` in `packages/contract`, with Zod's messages and issue paths" },
  { name: "PostgreSQL, pooling, transactions", built: "Blood package", status: "Works", how: "`pg`, `sql`, `sql.pg`; `@derive(sql.Row)` everywhere, `@derive(sql.Table)` where whole rows are written" },
  { name: "Migrations", built: "Blood package", status: "Works", how: "`sql.migrate` with checksums inside a runner with the reference's advisory lock; same schema as the reference (`just schema-diff`)" },
  { name: "Sessions, cookies, passwords", built: "Blood", status: "Works", how: "HMAC cookies and scrypt from `std.crypto`; both backends read each other's sessions and hashes" },
  { name: "Passkeys (WebAuthn)", built: "Rust behind FFI", status: "Works", how: "`webauthn-rs-core`, as in the reference; Blood has no WebAuthn library" },
  { name: "Encrypted account keys, recovery kit, retained content", built: "Blood", status: "Works", how: "The server only stores and compares ciphertext, as in the reference" },
  { name: "OpenPGP and post-quantum keys", built: "Rust behind FFI", status: "Works", how: "`pgp` (rpgp), the reference's crate, for ML-KEM and ML-DSA certificates" },
  { name: "Calendar files and recurrence", built: "Blood", status: "Works", how: "`packages/ics` and `src/recurrence`, checked against the reference's golden files" },
  { name: "Time zones", built: "Blood package", status: "Works", how: "`time` over the system's tz database; the reference embeds its own copy" },
  { name: "Name sorting like browsers", built: "Rust behind FFI", status: "Works", how: "`icu_collator`; Blood has no collation" },
  { name: "Profile and Lists pictures", built: "Rust behind FFI", status: "Works", how: "`image` and `webp`; Blood's `image` package has no lossy WebP encoder" },
  { name: "Sender logos (BIMI)", built: "Rust behind FFI", status: "Mocked", how: "TXT lookup, certificate chain and SVG rendering in Rust, the rest in Blood; live DNS is never asked" },
  { name: "Apple Maps request signing (ES256), Unicode NFKC", built: "Rust behind FFI", status: "Works", how: "`p256` and `unicode-normalization`; Blood's `jwt` signs no ES256 and its text library has no normalization" },
  { name: "Outgoing requests to user links", built: "Blood", status: "Works, with limits", how: "`src/integrations/fetch.blood`: address check on the connection itself, redirects checked again, size and time limits. Reaches only servers with TLS 1.3" },
  { name: "S3 storage", built: "Blood", status: "Works", how: "Signature V4 over `http` and `std.crypto`, against the local S3 mock" },
  { name: "Mail server (Stalwart)", built: "Blood", status: "Works", how: "JMAP, administration and OAuth clients in `src/integrations/stalwart`, against a real local Stalwart" },
  { name: "App mail (noreply)", built: "Blood", status: "Works", how: "JMAP submission through the local Stalwart, which delivers only to local mailboxes" },
  { name: "Third-party lookups for Lists and Riftbound", built: "Blood", status: "Mocked", how: "Parsers and flows run against scripted answers; no request ever leaves the machine" },
  { name: "JMAP relay for the mail apps", built: "Blood", status: "Works, with limits", how: "`src/modules/mail/proxy.blood`: allow-list, account pinning, refreshed tokens; long answers are streamed. Request bodies are held in memory" },
  { name: "Live mail updates", built: "Blood", status: "Works", how: "Server-sent events from one hub thread, one watch on Stalwart per mailbox; an open stream holds no worker" },
  { name: "Apple push delivery, reminder and new-mail worker", built: "Blood", status: "Mocked", how: "`solace notifications`: HTTP/2 over Blood's `http` and `tls`, provider tokens signed in Rust. The real process runs against a local stand-in for Apple, which is never contacted, and mails reminders through the local Stalwart" },
  { name: "Retention cleanup", built: "Blood", status: "Works", how: "Hourly in the same process, with the reference's rules, windows and batches" },
]
