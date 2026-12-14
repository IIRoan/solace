import { expect, it, jest } from "@jest/globals";
import {
  MAIL_TRUST_MAX_PREVIOUS_KEYS,
  MAIL_TRUST_MAX_RECORDS,
  MailTrustBlockedError,
  normalizeMailTrustAddress,
  parseMailTrustState,
  observeMailTrustPin,
} from "../mail-key-continuity";

const first = {
  fingerprint: "A".repeat(40),
  publicKeyArmored: "SYNTHETIC first public key",
};
const second = {
  fingerprint: "B".repeat(40),
  publicKeyArmored: "SYNTHETIC second public key",
};
const now = "2026-11-10T00:00:00.000Z";
const email = "alice@solace.test";
const pin = observeMailTrustPin(undefined, email, first, now);
const state = { version: 1, revision: 1, pins: [pin] };

it("stores distinct normalized addresses only inside the sealed-state model", () => {
  const pins = [
    " Alice+A@Solace.Test ",
    "alice.a@solace.test",
    "alicea@solace.test",
    "ünicode@solace.test",
  ].map((address) => observeMailTrustPin(undefined, address, first, now));
  expect(parseMailTrustState({ ...state, pins }).pins.map((item) => item.email)).toEqual([
    "alice+a@solace.test",
    "alice.a@solace.test",
    "alicea@solace.test",
    "ünicode@solace.test",
  ]);
  expect(normalizeMailTrustAddress("Alice <ALICE+A@SOLACE.TEST>")).toBe("alice+a@solace.test");
});
it("keeps first observation and returns the unchanged pin", () => {
  expect(pin).toMatchObject({ revision: 1, firstSeen: now });
  expect(observeMailTrustPin(pin, "ALICE@SOLACE.TEST", first, now)).toBe(pin);
});
it("blocks replacement until the exact old fingerprint is approved", () => {
  expect(() => observeMailTrustPin(pin, email, second, now)).toThrow(MailTrustBlockedError);
  const next = observeMailTrustPin(pin, email, second, "2026-11-11T00:00:00.000Z", first.fingerprint);
  expect(next).toMatchObject({ ...second, revision: 2, firstSeen: now });
  expect(pin.fingerprint).toBe(first.fingerprint);
  expect(() => observeMailTrustPin(next, email, first, now, first.fingerprint)).toThrow(MailTrustBlockedError);
});
it("retains the primary pin when same-primary key material is refreshed", () => {
  const refreshed = { ...first, publicKeyArmored: "SYNTHETIC signed new subkey" };
  expect(observeMailTrustPin(pin, email, refreshed, now)).toMatchObject({ ...refreshed, revision: 2 });
});
it("reports newer schema versions as update-required without parsing them as empty", () => {
  expect(() => parseMailTrustState({ version: 4, future: "opaque" })).toThrow(
    expect.objectContaining({ problem: { kind: "update_required" } }),
  );
});
it.each([
  null,
  {},
  { version: 1, pins: [], extra: true },
  { version: 1, revision: 1, pins: [], externalSigners: [] },
  { version: 2, revision: 1, pins: [] },
  { version: 1, pins: [{ email: "alice@solace.test" }] },
])("rejects malformed trust state", (value) => {
  expect(() => parseMailTrustState(value)).toThrow(MailTrustBlockedError);
});
it("rejects duplicate addresses and invalid fingerprints", () => {
  expect(() => parseMailTrustState({ ...state, pins: [pin, pin] })).toThrow(MailTrustBlockedError);
  expect(() => observeMailTrustPin(undefined, email, { ...first, fingerprint: "directory-said-so" }, now))
    .toThrow(MailTrustBlockedError);
});
it("accepts a full history and rejects excess records without dropping any", () => {
  const pins = Array.from({ length: MAIL_TRUST_MAX_RECORDS }, (_, index) => ({
    ...pin, email: `synthetic-${index}@solace.test`,
  }));
  expect(parseMailTrustState({ ...state, pins }).pins).toEqual(pins);
  expect(() => parseMailTrustState({ ...state, pins: [...pins, pin] })).toThrow(MailTrustBlockedError);
});
it("bounds actual UTF-8 plaintext size even below record capacity", () => {
  const pins = Array.from({ length: 64 }, (_, index) => ({
    ...pin, email: `synthetic-${index}@solace.test`, publicKeyArmored: "é".repeat(8_000),
  }));
  expect(parseMailTrustState({ ...state, pins }).pins).toHaveLength(64);
  expect(() => parseMailTrustState({ ...state, pins: [...pins, { ...pin, publicKeyArmored: "é".repeat(8_000) }] }))
    .toThrow(expect.objectContaining({ problem: expect.objectContaining({ kind: "capacity" }) }));
});

it("keeps sender continuity notices separate from historical cryptographic signature facts", () => {
  const { getMailSecurityNotice } = jest.requireActual<
    typeof import("../encryption-notices")
  >("../encryption-notices");
  for (const state of [
    { kind: "missing" },
    { kind: "rollback" },
    { kind: "update_required" },
    { kind: "unavailable", reason: "history" },
  ] as const) {
    expect(
      getMailSecurityNotice({
        messageState: "inline_pgp",
        accountEncryptedAtRest: true,
        readState: "decrypted",
        signatureVerificationState: "verified",
        senderKeyTrustState: state,
      }).tone,
    ).toBe("warning");
  }
  const notice = getMailSecurityNotice({
    messageState: "inline_pgp",
    accountEncryptedAtRest: true,
    readState: "decrypted",
    signatureVerificationState: "verified",
    senderKeyTrustState: {
      kind: "key_changed",
      oldFingerprint: "A".repeat(40),
      newFingerprint: "B".repeat(40),
    },
  });
  expect(notice.label).toContain("sender key changed");
  expect(notice.description).toContain("Signature matches previous saved key");
  expect(notice.tone).toBe("warning");
  expect(notice.label).not.toContain("verified");
});

it("describes a failed signature against the retained key honestly when the directory key changed", () => {
  const { getMailSignatureVerificationLabel } = jest.requireActual<
    typeof import("../mail-key-continuity")
  >("../mail-key-continuity");
  expect(
    getMailSignatureVerificationLabel("failed", {
      kind: "key_changed",
      oldFingerprint: "A".repeat(40),
      newFingerprint: "B".repeat(40),
    }),
  ).toBe("Signature does not match saved key");
});

it("reads version 1 pins saved before key history existed, and starts their history on the next approved change", () => {
  const [saved] = parseMailTrustState(state).pins;
  expect(saved?.previous).toBeUndefined();
  const changed = observeMailTrustPin(saved, email, second, now, first.fingerprint);
  expect(changed).toMatchObject({ ...second, revision: 2, previous: [first] });
  const back = observeMailTrustPin(changed, email, first, now, second.fingerprint);
  expect(back.previous).toEqual([second]);
});

it("keeps a bounded key history and rejects history entries it does not know", () => {
  let current = pin;
  for (let index = 0; index < MAIL_TRUST_MAX_PREVIOUS_KEYS + 3; index += 1) {
    const next = {
      fingerprint: index.toString(16).toUpperCase().padStart(40, "C"),
      publicKeyArmored: `SYNTHETIC rotated key ${index}`,
    };
    current = observeMailTrustPin(current, email, next, now, current.fingerprint);
  }
  expect(current.previous).toHaveLength(MAIL_TRUST_MAX_PREVIOUS_KEYS);
  for (const previous of [
    { ...first, note: "unknown" },
    { ...first, publicKeyArmored: "x".repeat(131_073) },
  ])
    expect(() =>
      parseMailTrustState({
        ...state,
        pins: [{ ...current, previous: [previous] }],
      }),
    ).toThrow(MailTrustBlockedError);
});
