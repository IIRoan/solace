# Post-quantum migration

Solace is pre-release and has no real users. The pre-release rule in `AGENTS.md` permits breaking old clients and formats instead of retaining compatibility gates. New recovery and mail writers always use the current profile; there is no activation flag. See [the shared policy](crypto-policy.md) for the complete inventory, infrastructure evidence and validation limits.

## Current writers

- Account content uses an independent generation-2 AES-256-GCM account root. Device copies use local AES-256-GCM wrapping; web stores a non-extractable IndexedDB key, native a SecureStore key. No wrapping secret reaches the API.
- Password envelopes use bounded Argon2id with the shared policy defaults. Authentication derives a separate auth key; the password is never persisted.
- Mail vault **3** uses a v6 ML-DSA-65+Ed25519 signing primary and its sole ML-KEM-768+X25519 encryption subkey, with AES-256 content encryption. Its fresh random vault secret is sealed only under account root 2. New mailbox setup, rotation and vault writes reject older profiles. Provider capability errors never select a classical key instead.
- Recovery kits use **256 random bits**, the `SR2-` representation and separate v2 HKDF wrapping/proof/checksum domains. Proofs have an `rk2:` marker; the server stores only a salted `rk2:scrypt:` verifier, using the same bounded scrypt hasher as sign-in credentials. Unprefixed 128-bit keys and older SHA-256 verifiers (including earlier pre-release SR2 kits) require a new kit from an unlocked device.

One shared policy does not mean one key: content, local device wrapping, search, reminders, recovery and mail retain separate keys and derivation contexts. Account-root generation 2, mail-vault generation 3 and event row-binding format 2 describe different things.

## Existing development data

A password sign-in upgrades an earlier account root only after proving the device's key matches the committed password envelope. Its encrypted keyring retains keys needed for existing data; a retired key never seals the new root. The stable import-identifier key is preserved. A passkey-only session with an older root waits for password sign-in.

After unlock, web and native Mail migrate mail directly to v3 in the background, without blocking startup; native Calendar never touches mail keys. Every earlier private key is reprotected with a fresh vault secret. The API stores that encrypted vault before switching Stalwart and the directory. Compare-and-replace protects concurrent changes, certified continuity prevents unrelated key replacement, and an interrupted activation resumes its committed key instead of generating another one. Signing out or changing accounts cancels further work. An older vault remains usable to read its content, but cannot send or sign new app mail.

Authenticated `GET /api/e2ee/migration` derives completion from committed root/vault/directory metadata. `migrated` now requires account root 2 and, when mail exists, activated mail **3**; a stored vault awaiting activation remains pending. There is no client-set completion flag or writer-capability toggle. `scripts/post-quantum-status.sql` reports aggregate current-profile completion without identities.

An unlocked development device must explicitly create and save a new `SR2` kit to replace an older one. The account security screen reports old verifiers as requiring renewal. An obsolete kit cannot reset a password through the new API. Root changes also retire kits that do not contain the new root. Never mint unrelated replacement account keys over existing material; use an unlocked device to renew credentials or explicitly reset a disposable development account. This change performs no account or infrastructure reset.

The shared startup sweep re-seals older live events on-device through `GET /api/e2ee/upgrades` and the existing ciphertext compare-and-replace endpoint, preserving row identity, timing and concurrent edits. It also re-seals calendar/category names, app/mail settings and recent contacts through the owner-scoped `GET/PUT /api/e2ee/retained-content` inventory and ciphertext CAS. The full JSON value, original AAD format, IDs and metadata survive; an unlock or provider change cancels further writes. See [retained-content migration](retained-content-migration.md) for batch limits, conservative unknown counts, supported operations and the separate #274 retirement gate.

Retired keys remain while trash, feed URLs, reminders, folders, mail, offline/recovery copies and backups still need them. #291 remains partial, independently from current-key activation. Standard JMAP makes message bodies/blob references immutable; importing/deleting replacements is not an identity-preserving historical-mail migration. Re-encryption cannot revoke ciphertext or wrappers an attacker already copied. This JavaScript/backend increment requires no additional Swift/native runtime change or binary beyond the existing 1.0.9 requirement below.

## Release and verification

Deploy the matching API and web build with **new App Store binaries for both Calendar and Mail, app/runtime 1.0.9**. The Swift extension and generated policy are binary content; OTA alone is insufficient. Older Solace clients and pre-release recovery formats are unsupported. Update development installs together, and test installed Hermes, recovery on a second device, old/new mail and attachments, notification previews/reminders, sign-out/account switching, offline/restart and interrupted activation against the exact deployed Stalwart binary. Do not roll back to code that cannot read the current format.

Local Jest/real-crypto checks, Hermes bytecode compilation and generated Swift-policy tests are separate from installed iOS, Swift compilation, APNs and live deployment evidence. Source changes do not constitute a production deployment or App Store submission.

Mail remains standard OpenPGP, implemented by the existing Proton-maintained `@protontech/openpgp` dependency through the `openpgp` alias. No Proton service or proprietary mail protocol is introduced. Protected sends require every recipient to support hybrid encryption and the negotiated content key to use AES-256. An older/classical-only recipient cannot silently downgrade an encrypted send. Ordinary external plaintext or signed delivery still depends on peer capabilities and is not end-to-end encrypted.

#292 tracks transport, disk/backup verification and provider-dependent algorithms. Public hybrid TLS support, an AES-256 app root or a v3 activation report does not prove that every infrastructure connection or retained backup is post-quantum. Passkeys, APNs, DKIM and public certificates still have interoperable provider constraints; do not replace them with custom protocols or label unknown paths as quantum-resistant.
