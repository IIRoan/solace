# PostgreSQL subject-search regression (#186)

Build the test image, then run the disposable probe:

```sh
podman build -t localhost/solace-test-stalwart -f apps/stalwart/test-env/Dockerfile apps/stalwart
bun apps/stalwart/tests/probe-subject-search.mts --assert-fixed
```

The cleanup regression also inspects the real containers' anonymous volumes and checks that none remain:

```sh
STALWART_SUBJECT_TEST_IMAGE=localhost/solace-test-stalwart \
  bun test --timeout 300000 ./apps/stalwart/tests/subject-search.test.mts
```

`cargo xtask test-env up` also builds the image when its mail container is not already running; the explicit build avoids using a stale image while an existing test service stays up.

Each invocation creates fresh PostgreSQL 18 and Stalwart containers on an internal Podman network, publishes one random loopback port, and removes its containers, anonymous volumes and network. Images must already be local; `--image` selects a different built test image. It waits for PostgreSQL TCP readiness, then up to 180 seconds for the test plan and listener restart before signing in, so the temporary database initialization server and startup retries cannot trigger failures or login bans. It imports a synthetic PGP/MIME message as drafts, searches only for those drafts, inspects the original subject's synthetic index row, and destroys them. No submission is made. There are no production URL or credential options. PR CI runs this against the patched release binary.

Unmodified Stalwart 1.1.0 reproduces the issue: `calm`, `morning`, and the invented marker match, while `river` and the complete subject do not. The stored subject vector contains `riv`; English and simple queries produce `river`, whereas PostgreSQL's Norwegian query produces `riv` and matches. The probe checks both subject and general text filters, prefixes, quoted phrases, absent terms, English subjects and German literal words. It also rejects a phrase formed by joining the last and first words, which catches accidental concatenation of duplicate vectors. `--assert-fixed` requires the expected positive and negative results and a subject vector equal to PostgreSQL's `simple` output.

A separate run of the release's whatlang 0.18.0 dependency detects this exact subject as Norwegian Bokmal, confidence 0.0495658974. In the [release detector](https://github.com/stalwartlabs/stalwart/blob/v1.1.0/crates/nlp/src/language/detect.rs), even guesses below the 0.6 acceptance threshold enter the language-frequency map. [Indexing](https://github.com/stalwartlabs/stalwart/blob/v1.1.0/crates/email/src/message/index/search.rs) subsequently uses that map to resolve unknown languages. [Query detection](https://github.com/stalwartlabs/stalwart/blob/v1.1.0/crates/nlp/src/language/mod.rs) instead falls back below 0.3. This deterministic source trace and the observed Norwegian-compatible vector establish the mismatch; PostgreSQL does not retain the selected language beside the vector. Upstream tests also bypass the frequency-map fallback under `cfg(stalwart_tests)`, so a release-binary regression matters.

`stalwart-subject-search.patch` selects `simple` only for the PostgreSQL subject field. Existing queries already include the matching configuration; bodies, attachments, other stores, encrypted writers and client requests keep their existing behavior. No upstream report has been submitted.

Both consumer Dockerfiles install the same binary from the [stalwart-v1.3.0-solace.2 release](https://github.com/IIRoan/solace/releases/tag/stalwart-v1.3.0-solace.2) using `scripts/install-stalwart.sh`. The installer verifies the SHA-256 before executing the binary and rejects a version mismatch with the pinned official base image. Only the test image restores its network capability; production pods drop capabilities. The release includes the patched source tarball, both patches, build script, `Dockerfile.binary`, license and `SHA256SUMS`. The source is distributed under AGPL-3.0-only; the root README links this release from the existing web and native source-code entry point. Deleting an asset breaks future builds; the pinned checksum rejects replacement bytes.

## Updating Stalwart

The producer builds official 1.3.0 source at commit `0457bd74453630e61a9ade49e5587e3aa889119c`, using locked dependencies, the existing feature set, and the upstream target CPU and release profile. It fails if either patch no longer applies. The final binary disables SLP vectorization because Rust 1.99.1 stalls in that LLVM pass during fat LTO. Build once when updating the binary. Normal test and production image builds only download it.

```sh
podman build -f apps/stalwart/Dockerfile.binary -o type=local,dest=stalwart-build apps/stalwart
```

The export contains `stalwart` and its patched `source` tree. Package the source without `.git` or `target`, together with both patches, the build script, producer Dockerfile and source license. Record the upstream commit, recipe commit, build settings and binary checksum in the release notes and `SHA256SUMS`. Publish the binary and corresponding source together under a new release tag before updating the installer URL and checksum; then rebuild both consumer images and run both the subject-search and local DMARC probes and check the allocator settings. Update the upstream commit and base-image pin together for an upstream upgrade, and retire the subject-search patch once an official release preserves literal subject matches. Keep old release assets available for rebuilds and rollback.

Use the same official Stalwart tag and digest for the `installer` stage of [Dockerfile](../Dockerfile) and the [test image](../test-env/Dockerfile). The Chainguard runtime pin is independent. A change to the installer script alone also requests a production build. Check the upstream release notes for migration steps and compatibility between mixed versions before a rolling update.

Rehearse the update with disposable PostgreSQL data. Import a synthetic draft with the old image, stop it, back up the database, then start the candidate against the same database. Verify the draft ID, mailbox, message bytes, readiness, subject search and local delivery. Test recovery using the old image with a restored backup. An image rollback alone requires a compatible data format. Follow the [rollout instructions](../../../.zeabur/README.md) when reverting the runtime.

## Reindexing existing mail

Literal subject matches no longer depend on a guessed language. The deliberate tradeoff is that searching `report` does not expand to a subject containing only `reports`; searching `reports` or `report*` still finds it. Retaining both language-based expansion and literal matching would require a separate unstemmed vector with its own predicate, rather than concatenating duplicate vectors and introducing false phrase matches.

Upgrades between releases carrying this same patch preserve existing subject vectors. When replacing an unpatched binary, wait until every indexing node runs the patched binary, then queue an application-level rebuild through Stalwart's supported task API:

```sh
stalwart-cli create Task/StoreMaintenance \
  --field maintenanceType=reindexAccounts \
  --field 'status={"@type":"Pending","due":"2026-01-01T00:00:00Z"}'
```

Use the existing authenticated operator CLI configuration; no credentials belong in this document. The past due time starts the task immediately. It queues one rebuild per account; monitor `IndexQueueStatus` until those queues drain before checking existing mail. A PostgreSQL `REINDEX` only rebuilds database indexes over the existing vectors and cannot regenerate the lost original words. Reindexing before all old writers have stopped can reintroduce their stemmed vectors. Rolling back the image remains schema-compatible; another application rebuild restores the previous search behavior if required.
