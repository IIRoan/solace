# Post-quantum migration

Solace is pre-release and has no real users. The pre-release rule in `AGENTS.md` permits breaking old clients and formats instead of retaining compatibility gates. New recovery and mail writers always use the current profile; there is no activation flag. See [the shared policy](crypto-policy.md) for the complete inventory, infrastructure evidence and validation limits.

## Current writers

- Account content uses an independent generation-2 AES-256-GCM account root. Device copies use local AES-256-GCM wrapping; web stores a non-extractable IndexedDB key, native a SecureStore key. No wrapping secret reaches the API.
- Password envelopes use bounded Argon2id with the shared policy defaults. Authentication derives a separate auth key; the password is never persisted.
- Mail vault **3** uses a v6 ML-DSA-65+Ed25519 signing primary and its sole ML-KEM-768+X25519 encryption subkey, with AES-256 content encryption. Its fresh random vault secret is sealed only under account root 2. New mailbox setup, rotation and vault writes reject older profiles. Provider capability errors never select a classical key instead.
- Recovery kits use **256 random bits**, the `SR2-` representation and separate v2 HKDF wrapping/proof/checksum domains. Proofs have an `rk2:` marker; the server stores only a salted `rk2:scrypt:` verifier, using the same bounded scrypt hasher as sign-in credentials. Unprefixed 128-bit keys and older SHA-256 verifiers (including earlier pre-release SR2 kits) require a new kit from an unlocked device.

One shared policy does not mean one key: content, local device wrapping, search, reminders, recovery and mail retain separate keys and derivation contexts. Account-root generation 2, mail-vault generation 3 and event row-binding format 2 describe different things.

## Existing development data

Current clients open a generation-2 account root and use mail vault 3 for signing and sending. First enrollment proves the sign-in credential, then opens the envelope that won the account lock. A stale device must show that its key is covered by the committed keyring before replacing its local copy. The API accepts only local AES device registrations and rejects wrapped device keys.

There is no sign-in upgrade, background mail rotation, migration status endpoint or aggregate activation script. For a development account still on root 1, the new client stops at recovery and preserves local key material. A mailbox on an older vault cannot send or sign new app mail. Before updating a development account that needs those upgrades, use the preceding matching client and API to finish password sign-in and Mail activation, including any interrupted rotation. An excluded test account can remain untouched. This change performs no reset and contains no account exceptions.

Deploy matching API, web and native JavaScript changes together. An older client can still attempt the removed routes. Install matching native binaries as described in [Release and verification](#release-and-verification). For verification, inspect committed envelope and vault versions, confirm the directory key matches the vault, and test a signed send and a second-device read. Do not infer historical coverage from the current versions.

Only a generation-2 account can create a recovery kit. Replace a generation-1 kit or an obsolete verifier on an unlocked device and save the new `SR2` kit. A current kit that holds the only wrapped copy of the account keys must be recovered before enrollment or kit deletion. The account security screen reports old verifiers as requiring renewal. An obsolete kit cannot reset a password through the new API. Never mint unrelated replacement account keys over existing material; use an unlocked device to renew credentials or explicitly reset a disposable development account.

The shared startup sweep re-seals older live events on-device through `GET /api/e2ee/upgrades` and the existing ciphertext compare-and-replace endpoint, preserving row identity, timing and concurrent edits. It also re-seals calendar/category names, app/mail settings, recent contacts, feed URLs, own Lists ideas, sealed shared-list keys and saved trash events/reminders through the owner-scoped `GET/PUT /api/e2ee/retained-content` inventory and ciphertext CAS. Trash locks serialize with restore/purge; notification bytes are authenticated and rewrapped without changing timing or text. Web/native Mail separately reseal custom folder names through state-guarded JMAP updates and the saved mail keys through their own conditional write. The full JSON value, original AAD format, IDs and metadata survive; an unlock or provider change cancels further writes. See [retained-content migration](retained-content-migration.md) for batch limits, conservative unknown counts, supported operations and the separate #274 retirement gate.

Retired keys remain while any unreadable/unclassified trash, feed URL, reminder, folder, mail, offline/recovery copy or backup still needs them. Implemented resealing does not certify authenticated coverage or backup expiry; [the retirement checks](retained-content-migration.md#retirement-checks) do that per key and reader, independently from current-key activation. Standard JMAP makes message bodies/blob references immutable; importing/deleting replacements is not an identity-preserving historical-mail migration. Re-encryption cannot revoke ciphertext or wrappers an attacker already copied.

## Release and verification

Both Calendar and Mail require **app/runtime 1.0.10 or newer**. Rebuild and install both apps with their Swift notification extensions. An OTA update cannot replace the extension. An older installation must open the updated app after installation to refresh the shared Keychain. Until it does, an unavailable key or grant leaves the push generic.

Calendar writes the reminder format (`reminder_format`) and the derived keyring (`notification_keys_v2`), including keys for older reminders. Mail uses only `mail_preview_auth_v1`. The app deletes the obsolete single key and full session cookie on launch, even offline. Neither extension reads those items. No account root, mailbox, message, reminder or recovery kit is deleted by the upgrade.

### Rollout record for #263 and #264

On 2026-12-20 the API (2/2), jobs (1/1), notifications (2/2) and web (2/2) were ready on `4f6e744a` before the settings and notification cleanup. The earlier migration rollout and second-device verification are tracked in [#265](https://github.com/IIRoan/solace/issues/265).

- Repeated read-only checks covered six accounts and six linked mailboxes. Four had account key 2, vault 3 and the current directory and wrapping algorithms. The owner confirmed that both remaining accounts on key 1 and vault 1 are disposable development accounts and excluded them from this rollout. Both were left untouched. No in-scope activation or recovery-kit renewal was pending.
- The owner confirmed installed-device and push checks for Calendar and Mail 1.0.10. The web tests separately cover password sign-in in a fresh browser, replacement-kit recovery, encrypted drafts, Sent copies and attachment downloads.
- These counts record this rollout only. Never subtract a fixed number from future counts or treat an older version as evidence that an account is disposable. Historical readers and keys stay in place under #274 and #291.

### Release verification checklist

1. Before and after rollout, record the running API, jobs, notifications and web revisions and ready replica counts. Confirm both installed builds and their extension versions match the release. Keep only revisions, aggregate counts and generic outcomes.
2. With read-only access, count accounts missing a password envelope separately from envelopes whose `key_version` differs from 2 or whose wrapped key is empty. For linked directory entries include missing vaults, empty wrapped secrets, a vault version other than 3, a wrapper other than `e2ee-account-key-v2` or a directory algorithm other than `openpgp-mldsa65-ed25519-mlkem768-x25519`. Count obsolete recovery kits separately. Repeat after a new sign-in and sync. Report exclusions separately and only when confirmed by the owner. Stop for unresolved accounts and follow [Existing development data](#existing-development-data).
3. On a fresh device sign in with the password and open existing encrypted content. On a disposable account create and replace an SR2 kit, recover on another device and reopen the same content after an offline restart. Check signing under Hermes, drafts, Sent, old and new messages and attachments against the exact deployed Stalwart binary.
4. Deliver current and retained-key reminders and a Mail push to installed iOS builds. Check the title, time and scoped preview. Repeat with a missing or expired credential, after sign-out and across an account switch. The prior account’s details must never appear. Confirm the old Keychain items are absent after launch.
5. Keep #291 and #274 independent of activation. A rollback must still open the current envelopes and vaults and preserve scoped preview authorization. If a release fails, stop promotion and restore the last verified compatible builds together. Do not restore an older writer over current data.

Local Jest/real-crypto checks, Hermes bytecode compilation and generated Swift-policy tests are separate from installed iOS, Swift compilation, APNs and live deployment evidence. Source changes do not constitute a production deployment or App Store submission.

Mail remains standard OpenPGP, implemented by the existing Proton-maintained `@protontech/openpgp` dependency through the `openpgp` alias. No Proton service or proprietary mail protocol is introduced. Protected sends require every recipient to support hybrid encryption and the negotiated content key to use AES-256. An older/classical-only recipient cannot silently downgrade an encrypted send. Ordinary external plaintext or signed delivery still depends on peer capabilities and is not end-to-end encrypted.

#292 tracks transport, disk/backup verification and provider-dependent algorithms. [The bounded transport verifier](crypto-transport-verification.md) records endpoint capability without credentials or raw logs; actual application/native negotiation and storage/backup evidence remain separate gates. Public hybrid TLS support, an AES-256 app root or a current mail vault does not prove that every infrastructure connection or retained backup is post-quantum. Passkeys, APNs, DKIM and public certificates still have interoperable provider constraints; do not replace them with custom protocols or label unknown paths as quantum-resistant.
