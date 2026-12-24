import { expect, it, jest } from "@jest/globals";
import {
  MailTrustBlockedError,
  type MailTrustProblem,
} from "@workspace/calendar-core";
import {
  createMailTrustAnchor,
  MailTrustApiService,
  MailTrustClient,
  type PutMailTrustRequest,
  resolveMailTrustRecipient,
  reviewMailTrustSender,
} from "../mail-trust";
import { MailTrustStore } from "../../test-fixtures/mail-trust";
import { HttpClient } from "../http-client";
import { spyOnRequests } from "./spy-on-requests";

const A = "A".repeat(40),
  B = "B".repeat(40),
  C = "C".repeat(40);
const now = "2026-11-10T00:00:00.000Z";
const ROTATED_BY_A = "PUBLIC-C-CERTIFIED-BY-A";

async function setup() {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const encrypt = async (value: unknown, aad: string) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
      key,
      new TextEncoder().encode(JSON.stringify(value)),
    );
    return JSON.stringify({
      iv: Buffer.from(iv).toString("base64"),
      ciphertext: Buffer.from(bytes).toString("base64"),
    });
  };
  const decrypt = async (ciphertext: string, aad: string) => {
    try {
      const value = JSON.parse(
        ciphertext.startsWith("mt1.") ? ciphertext.slice(4) : ciphertext,
      ) as { iv: string; ciphertext: string };
      const bytes = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: Buffer.from(value.iv, "base64"),
          additionalData: new TextEncoder().encode(aad),
        },
        key,
        Buffer.from(value.ciphertext, "base64"),
      );
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      return null;
    }
  };
  const store = new MailTrustStore();
  let current = true;
  let beforeWrite: (() => Promise<void>) | null = null;
  const { records, commit } = store;
  const readRecord = jest.fn(async (id: string) => {
    const value = records.get(id);
    if (!value) throw { statusCode: 404 };
    return value;
  });
  const writes = jest.fn(
    async (body: PutMailTrustRequest) => {
      const action = beforeWrite;
      beforeWrite = null;
      await action?.();
      return commit(body);
    },
  );
  const reads = jest.fn(async (_fresh?: boolean) => store.read());
  const inspect = jest.fn(
    async (
      armored: string,
      known?: string,
      _purpose?: "send" | "verify" | "saved_signer",
      certifiedAddress?: string,
    ) => {
      const fingerprint = new Map([
        ["PUBLIC-A", A],
        ["PUBLIC-B", B],
        ["PUBLIC-C", C],
        ["PUBLIC-A-SUBKEY", A],
        [ROTATED_BY_A, C],
      ]).get(armored);
      if (!fingerprint) throw new Error("Synthetic invalid key");
      // The synthetic rotation is certified by A for alice only, as the real inspection checks.
      const certifiedByKnown =
        armored === ROTATED_BY_A &&
        known === "PUBLIC-A" &&
        certifiedAddress === "alice@solace.test";
      return {
        fingerprint,
        publicKeyArmored: armored,
        ...(certifiedByKnown ? { certifiedByKnown } : {}),
      };
    },
  );
  let anchorUnavailable = false;
  const anchors = new Map<string, string>();
  const anchorWrites = jest.spyOn(anchors, "set");
  const create = (accountId = "user-a", device = Math.random().toString()) => {
    const anchor = createMailTrustAnchor({
      accountId,
      encryptJson: encrypt,
      decryptJson: decrypt,
      readCiphertext: async () => {
        if (anchorUnavailable)
          throw new Error("Synthetic local storage failure");
        return anchors.get(device) ?? null;
      },
      writeCiphertext: async (value) => {
        if (anchorUnavailable)
          throw new Error("Synthetic local storage failure");
        anchors.set(device, value);
        return true;
      },
    });
    return new MailTrustClient({
      accountId,
      isCurrent: () => current,
      read: reads,
      readRecord,
      write: writes,
      encryptJson: encrypt,
      decryptJson: decrypt,
      inspectKey: inspect,
      readAnchor: anchor.read,
      markEstablished: anchor.mark,
      now: () => now,
    });
  };
  return {
    client: create("user-a", "first-device"),
    anchors,
    anchorWrites,
    setAnchorUnavailable: (value: boolean) => {
      anchorUnavailable = value;
    },
    create,
    encrypt,
    decrypt,
    reads,
    readRecord,
    records,
    commit,
    writes,
    inspect,
    get row() {
      return store.row;
    },
    set row(value: string | null) {
      store.row = value;
    },
    setCurrent: (value: boolean) => {
      current = value;
    },
    beforeWrite: (action: () => Promise<void>) => {
      beforeWrite = action;
    },
  };
}
async function problemOf(promise: Promise<unknown>): Promise<MailTrustProblem> {
  try {
    await promise;
    throw new Error("Expected a blocked operation");
  } catch (error: unknown) {
    if (!(error instanceof MailTrustBlockedError)) throw error;
    return error.problem;
  }
}

it("never creates a pin when a read encounters a new sender", async () => {
  const s = await setup();
  expect(
    await s.client.lookupVerificationKey("alice@solace.test"),
  ).toBeUndefined();
  expect(s.writes).not.toHaveBeenCalled();
  expect(s.row).toBeNull();
});
it("persists ciphertext before returning the first send key and reads only the pinned key", async () => {
  const s = await setup();
  expect(
    await s.client.ensureRecipient(" Alice@Solace.Test ", "PUBLIC-A"),
  ).toBe("PUBLIC-A");
  expect(s.writes).toHaveBeenCalledTimes(1);
  expect(s.row).not.toContain("alice");
  expect(s.row).not.toContain(A);
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-A",
  );
  expect(s.writes).toHaveBeenCalledTimes(1);
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-b")).toBeNull();
  expect(
    await s.decrypt(s.row ?? "", "mail-trust-anchor:v1:user-a"),
  ).toBeNull();
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({
    version: 3,
    pins: [{ email: "alice@solace.test", fingerprint: A, recordId: expect.any(String) }],
  });
});
it("does not rewrite an unchanged sender anchor on repeated lookups", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  await s.client.lookupVerificationKey("alice@solace.test");
  await s.client.lookupVerificationKey("alice@solace.test");
  expect(s.anchorWrites).toHaveBeenCalledTimes(1);
});

it("reports a saved key for any recipient form of a pinned address without writing", async () => {
  const s = await setup();
  expect(await s.client.hasSavedKey(["alice@solace.test"])).toBe(false);
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  expect(
    await s.client.hasSavedKey(["friend@example.test", "Alice <ALICE@solace.test>"]),
  ).toBe(true);
  expect(await s.client.hasSavedKey(["alice+orders@solace.test"])).toBe(true);
  expect(await s.client.hasSavedKey(["friend@example.test"])).toBe(false);
  expect(s.writes).toHaveBeenCalledTimes(1);
});
it("retains the existing pin on changed-key detection, cancellation and failed approval", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const saved = s.row;
  expect(
    await problemOf(s.client.ensureRecipient("alice@solace.test", "PUBLIC-B")),
  ).toMatchObject({ kind: "changed", oldFingerprint: A, newFingerprint: B });
  expect(s.row).toBe(saved);
  expect(
    await problemOf(
      s.client.ensureRecipient("alice@solace.test", "PUBLIC-C", {
        oldFingerprint: A,
        newFingerprint: B,
      }),
    ),
  ).toMatchObject({ kind: "review_changed" });
  expect(s.row).toBe(saved);
  expect(
    await s.client.ensureRecipient("alice@solace.test", "PUBLIC-B", {
      oldFingerprint: A,
      newFingerprint: B,
    }),
  ).toBe("PUBLIC-B");
  // The replaced key stays after the current one, so mail signed before the change still verifies.
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-B\nPUBLIC-A",
  );
});
it("refreshes same-primary signed key material without treating it as a new primary", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A-SUBKEY");
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-A-SUBKEY",
  );
});
it("serializes rapid changes to different peers on one device", async () => {
  const s = await setup();
  await Promise.all([
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
    s.client.ensureRecipient("bob@solace.test", "PUBLIC-B"),
  ]);
  const state = await s.decrypt(s.row ?? "", "mail-trust:v1:user-a");
  expect(state).toMatchObject({
    pins: [{ email: "alice@solace.test" }, { email: "bob@solace.test" }],
  });
});
it("re-evaluates and merges an independent peer after a CAS conflict", async () => {
  const s = await setup();
  const other = s.create();
  s.beforeWrite(async () => {
    await other.ensureRecipient("bob@solace.test", "PUBLIC-B");
  });
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  expect(await s.client.lookupVerificationKey("bob@solace.test")).toBe(
    "PUBLIC-B",
  );
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-A",
  );
});
it("does not overwrite another device's different first key for the same peer", async () => {
  const s = await setup();
  const other = s.create();
  s.beforeWrite(async () => {
    await other.ensureRecipient("alice@solace.test", "PUBLIC-B");
  });
  expect(
    await problemOf(s.client.ensureRecipient("alice@solace.test", "PUBLIC-A")),
  ).toMatchObject({ kind: "changed", oldFingerprint: B, newFingerprint: A });
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-B",
  );
});
it("blocks missing history after establishment and resets only through the reviewed CAS", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  s.row = null;
  const problem = await problemOf(
    s.client.ensureRecipient("bob@solace.test", "PUBLIC-B"),
  );
  expect(problem).toMatchObject({
    kind: "missing",
    expectedEncryptedTrust: null,
  });
  await s.client.reset(problem);
  expect(
    await s.client.lookupVerificationKey("alice@solace.test"),
  ).toBeUndefined();
  await s.client.ensureRecipient("bob@solace.test", "PUBLIC-B");
  expect(await s.client.lookupVerificationKey("bob@solace.test")).toBe(
    "PUBLIC-B",
  );
});
it("does not reset a newer version, a changed remote blob, or unavailable routes", async () => {
  const s = await setup();
  s.row =
    "mt1." +
    (await s.encrypt({ version: 4, future: true }, "mail-trust:v1:user-a"));
  const saved = s.row;
  const newer = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(newer.kind).toBe("update_required");
  await expect(s.client.reset(newer)).rejects.toBeInstanceOf(
    MailTrustBlockedError,
  );
  expect(s.row).toBe(saved);
  s.row = "SYNTHETIC-corrupt";
  const malformed = await problemOf(
    s.client.lookupVerificationKey("alice@solace.test"),
  );
  expect(malformed).toMatchObject({
    kind: "unavailable",
    expectedEncryptedTrust: "SYNTHETIC-corrupt",
  });
  s.row = saved;
  await expect(s.client.reset(malformed)).rejects.toBeInstanceOf(
    MailTrustBlockedError,
  );
  expect(s.row).toBe(saved);
  s.reads.mockRejectedValueOnce({ statusCode: 404 });
  const absent = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(absent).toEqual({ kind: "unavailable" });
  await expect(s.client.reset(absent)).rejects.toBeInstanceOf(
    MailTrustBlockedError,
  );
});
it("does not use a malformed pin whose armored key disagrees with its fingerprint", async () => {
  const s = await setup();
  s.row =
    "mt1." +
    (await s.encrypt(
      {
        version: 1,
        revision: 1,
        pins: [
          {
            email: "alice@solace.test",
            fingerprint: A,
            publicKeyArmored: "PUBLIC-B",
            revision: 1,
            firstSeen: now,
          },
        ],
      },
      "mail-trust:v1:user-a",
    ));
  expect(
    (await problemOf(s.client.lookupVerificationKey("alice@solace.test"))).kind,
  ).toBe("unavailable");
  expect(
    (await problemOf(s.client.ensureRecipient("alice@solace.test", "PUBLIC-A")))
      .kind,
  ).toBe("unavailable");
  expect(s.writes).not.toHaveBeenCalled();
});
it("does not release a key on failed persistence or stale sessions", async () => {
  const s = await setup();
  s.writes.mockRejectedValueOnce({ statusCode: 503 });
  expect(
    (await problemOf(s.client.ensureRecipient("alice@solace.test", "PUBLIC-A")))
      .kind,
  ).toBe("unavailable");
  expect(s.row).toBeNull();
  s.setCurrent(false);
  await expect(
    s.client.lookupVerificationKey("alice@solace.test"),
  ).rejects.toThrow("session changed");
});
it("checks session generation again after encryption and before any upload", async () => {
  const s = await setup();
  s.reads.mockImplementationOnce(async () => {
    s.setCurrent(false);
    return { encryptedTrust: null };
  });
  await expect(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  ).rejects.toThrow("session changed");
  expect(s.writes).not.toHaveBeenCalled();
});
it("re-fetches the reviewed key and refuses a second rotation while the dialog was open", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  let lookups = 0;
  await expect(
    resolveMailTrustRecipient({
      client: s.client,
      email: "alice@solace.test",
      isCurrent: () => true,
      lookup: async () => (++lookups === 1 ? "PUBLIC-B" : "PUBLIC-C"),
      review: async () => "approve",
    }),
  ).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    "PUBLIC-A",
  );
  expect(lookups).toBe(2);
});
it("requires a deliberate retry after reset rather than sending through it", async () => {
  const s = await setup();
  s.row = "SYNTHETIC-corrupt";
  await expect(
    resolveMailTrustRecipient({
      client: s.client,
      email: "alice@solace.test",
      isCurrent: () => true,
      lookup: async () => "PUBLIC-A",
      review: async () => "reset",
    }),
  ).rejects.toMatchObject({ problem: { kind: "reset_complete" } });
  expect(
    await s.client.lookupVerificationKey("alice@solace.test"),
  ).toBeUndefined();
});
it("strictly validates the additive API response and never retries a conditional PUT blindly", async () => {
  const http = new HttpClient({ baseURL: "https://api.example.test" });
  spyOnRequests(http, "get").mockResolvedValue({ wrong: true } as never);
  const put = spyOnRequests(http, "put")
    .mockResolvedValue({ encryptedTrust: "SYNTHETIC" } as never);
  const api = new MailTrustApiService(http, () => true);
  await expect(api.get()).rejects.toBeDefined();
  expect(
    await api.put({
      records: [],
      encryptedTrust: "SYNTHETIC",
      expectedEncryptedTrust: null,
    }),
  ).toEqual({ encryptedTrust: "SYNTHETIC" });
  expect(put).toHaveBeenCalledWith("/api/mail/trust", expect.any(Object), {
    retries: 0,
    isCurrent: expect.any(Function),
  });
});
it("keeps establishment markers opaque, purpose-bound and invalid when corrupted", async () => {
  const s = await setup();
  let stored: string | null = null;
  let writes = 0;
  const anchor = createMailTrustAnchor({
    accountId: "user-a",
    encryptJson: s.encrypt,
    decryptJson: s.decrypt,
    readCiphertext: async () => stored,
    writeCiphertext: async (value) => {
      writes++;
      stored = value;
      return true;
    },
  });
  expect(await anchor.read()).toBeNull();
  await anchor.mark(7);
  await anchor.mark(7);
  expect(writes).toBe(1);
  await expect(anchor.mark(6)).rejects.toMatchObject({ problem: { kind: "rollback" } });
  stored = null;
  await anchor.mark(7);
  expect(writes).toBe(2);
  expect(stored).not.toContain("established");
  expect(await anchor.read()).toBe(7);
  const reopened = createMailTrustAnchor({
    accountId: "user-b",
    encryptJson: s.encrypt,
    decryptJson: s.decrypt,
    readCiphertext: async () => stored,
    writeCiphertext: async () => true,
  });
  await expect(reopened.read()).rejects.toThrow("Local key-history revision");
});

it("does not call it a rollback when another tab saves a newer history while this one marks its own", async () => {
  const s = await setup();
  let stored: string | null = null;
  const anchor = (beforeWrite: () => Promise<void> = async () => {}) =>
    createMailTrustAnchor({
      accountId: "user-a",
      encryptJson: s.encrypt,
      decryptJson: s.decrypt,
      readCiphertext: async () => stored,
      writeCiphertext: async (value, expected) => {
        await beforeWrite();
        if (stored !== expected) return false;
        stored = value;
        return true;
      },
    });
  const other = anchor();
  await other.mark(5);
  const slower = anchor(() => other.mark(7));

  await slower.mark(6);

  expect(await anchor().read()).toBe(7);
  await expect(slower.mark(6)).rejects.toMatchObject({ problem: { kind: "rollback" } });
});

it("never resets an explicit future wire version even if the caller supplies an old unavailable review", async () => {
  const s = await setup();
  s.row = "mt2.SYNTHETIC-new-format";
  const problem = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(problem.kind).toBe("update_required");
  await expect(
    s.client.reset({
      kind: "unavailable",
      expectedEncryptedTrust: s.row,
      resetAllowed: true,
    }),
  ).rejects.toMatchObject({ problem: { kind: "update_required" } });
  expect(s.row).toBe("mt2.SYNTHETIC-new-format");
  expect(s.writes).not.toHaveBeenCalled();
});

it("reconciles a committed first pin after a lost response without writing it again", async () => {
  const s = await setup();
  s.writes.mockImplementationOnce(async (body) => {
    s.commit(body);
    throw { statusCode: 503 };
  });
  const problem = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(problem.kind).toBe("unavailable");
  expect(problem.resetAllowed).toBe(false);
  expect(await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A")).toBe(
    "PUBLIC-A",
  );
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("can explicitly recover a known empty corrupt blob without treating it as absent history", async () => {
  const s = await setup();
  s.row = "";
  const problem = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(problem).toMatchObject({
    kind: "unavailable",
    expectedEncryptedTrust: "",
    resetAllowed: true,
  });
  await s.client.reset(problem);
  expect(
    await s.client.lookupVerificationKey("alice@solace.test"),
  ).toBeUndefined();
  expect(s.row?.startsWith("mt1.")).toBe(true);
});

it("read inspection reports distinct unpinned, changed, unavailable, missing and update-required states without creating pins", async () => {
  const s = await setup();
  const directory = jest.fn(async () => "PUBLIC-B");
  expect(
    (await s.client.verifySender("alice@solace.test", directory))
      .senderKeyTrustState?.kind,
  ).toBe("unpinned");
  expect(directory).toHaveBeenCalledTimes(1);
  expect(s.writes).not.toHaveBeenCalled();
  directory.mockClear();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const changed = await s.client.verifySender("alice@solace.test", directory);
  expect(changed).toMatchObject({
    senderPublicKeyArmored: "PUBLIC-A",
    senderKeyTrustState: {
      kind: "key_changed",
      oldFingerprint: A,
      newFingerprint: B,
    },
  });
  directory.mockRejectedValueOnce(new Error("offline"));
  expect(
    await s.client.verifySender("alice@solace.test", directory),
  ).toMatchObject({
    senderPublicKeyArmored: "PUBLIC-A",
    senderKeyTrustState: { kind: "unavailable", reason: "directory" },
  });
  s.row = null;
  expect(
    (await s.client.verifySender("alice@solace.test", directory))
      .senderKeyTrustState?.kind,
  ).toBe("missing");
  s.row = "mt2.SYNTHETIC";
  expect(
    (await s.client.verifySender("alice@solace.test", directory))
      .senderKeyTrustState?.kind,
  ).toBe("update_required");
  s.row = "broken";
  expect(await s.client.verifySender("alice@solace.test", directory)).toEqual({
    senderKeyTrustState: { kind: "unavailable", reason: "history" },
  });
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("retries a failed first PUT without falsely declaring missing established history", async () => {
  const s = await setup();
  s.writes.mockRejectedValueOnce({ statusCode: 503 });
  await expect(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  ).rejects.toBeInstanceOf(MailTrustBlockedError);
  expect(s.anchors.size).toBe(0);
  expect(s.row).toBeNull();
  await expect(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  ).resolves.toBe("PUBLIC-A");
  expect(s.anchors.size).toBe(1);
});
it("degrades unavailable local storage without blocking healthy server history or offering reset", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  s.setAnchorUnavailable(true);
  await expect(
    s.client.ensureRecipient("bob@solace.test", "PUBLIC-B"),
  ).resolves.toBe("PUBLIC-B");
  const verification = await s.client.verifySender(
    "alice@solace.test",
    async () => "PUBLIC-A",
  );
  expect(verification).toMatchObject({
    senderPublicKeyArmored: "PUBLIC-A",
    senderKeyTrustState: { kind: "unavailable", reason: "local" },
  });
  const ciphertext = s.row;
  await expect(
    s.client.reset({
      kind: "unavailable",
      resetAllowed: true,
      expectedEncryptedTrust: ciphertext,
    }),
  ).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  expect(s.row).toBe(ciphertext);
});
it("blocks replay of a valid older blob dropping later pins, including after reopening this device", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const old = s.row;
  await s.client.ensureRecipient("bob@solace.test", "PUBLIC-B");
  const latest = s.row;
  s.row = old;
  expect(
    await problemOf(s.client.ensureRecipient("carol@solace.test", "PUBLIC-C")),
  ).toMatchObject({ kind: "rollback", resetAllowed: true });
  const reopened = s.create("user-a", "first-device");
  expect(
    await problemOf(reopened.lookupVerificationKey("bob@solace.test")),
  ).toMatchObject({ kind: "rollback" });
  const freshDevice = s.create("user-a", "fresh-device");
  await expect(
    freshDevice.lookupVerificationKey("alice@solace.test"),
  ).resolves.toBe("PUBLIC-A");
  s.row = latest;
  await expect(reopened.lookupVerificationKey("bob@solace.test")).resolves.toBe(
    "PUBLIC-B",
  );
});
it("removes only the selected capacity pin using exact ciphertext and fingerprint CAS", async () => {
  const s = await setup();
  const pins = Array.from({ length: 255 }, (_, index) => ({
    email: `synthetic-${index}@solace.test`,
    fingerprint: A,
    publicKeyArmored: "PUBLIC-A",
    firstSeen: now,
    revision: 1,
  }));
  s.row = "mt1." + await s.encrypt({ version: 1, revision: pins.length, pins }, "mail-trust:v1:user-a");
  await s.client.ensureRecipient("synthetic-255@solace.test", "PUBLIC-A");
  expect(s.records.size).toBe(256);
  const full = new Map(s.records);
  const problem = await problemOf(
    s.client.ensureRecipient("one-more@solace.test", "PUBLIC-B"),
  );
  expect(problem.kind).toBe("capacity");
  expect(problem.removablePins).toHaveLength(256);
  expect(s.records).toEqual(full);
  await expect(
    s.client.removePin(problem, {
      email: "synthetic-4@solace.test",
      fingerprint: B,
    }),
  ).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  await s.client.removePin(problem, {
    email: "synthetic-4@solace.test",
    fingerprint: A,
  });
  await expect(
    s.client.removePin(problem, {
      email: "synthetic-5@solace.test",
      fingerprint: A,
    }),
  ).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  await s.client.ensureRecipient("one-more@solace.test", "PUBLIC-B");
  const state = (await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")) as {
    revision: number;
    pins: { email: string }[];
  };
  expect(state.pins).toHaveLength(256);
  // The last pin splits the old history in the same write, followed by removal and replacement.
  expect(state.revision).toBe(pins.length + 3);
  expect(s.records.size).toBe(256);
  expect([...full].filter(([id, value]) => s.records.get(id) === value)).toHaveLength(255);
  expect(
    state.pins.some((pin) => pin.email === "synthetic-4@solace.test"),
  ).toBe(false);
  expect(
    state.pins.some((pin) => pin.email === "synthetic-5@solace.test"),
  ).toBe(true);
});

it("reviews a changed sender while reading and changes a pin only after explicit approval and a fresh directory check", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const original = s.row;
  const input = {
    client: s.client,
    email: "alice@solace.test",
    isCurrent: () => true,
    lookup: async () => "PUBLIC-B",
  };
  await reviewMailTrustSender({ ...input, review: async () => "cancel" });
  expect(s.row).toBe(original);
  await reviewMailTrustSender({ ...input, review: async () => "approve" });
  await expect(
    s.client.lookupVerificationKey("alice@solace.test"),
  ).resolves.toBe("PUBLIC-B\nPUBLIC-A");
  const fresh = await setup();
  await reviewMailTrustSender({
    ...input,
    client: fresh.client,
    review: async () => "approve",
  });
  expect(fresh.row).toBeNull();
});

it("does not parse the pinned sender twice during one verification", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  s.inspect.mockClear();
  await s.client.verifySender("alice@solace.test", async () => "PUBLIC-A");
  expect(s.inspect).toHaveBeenCalledTimes(2);
  expect(
    s.inspect.mock.calls.filter((call) => call[2] === "verify"),
  ).toHaveLength(1);
});

it("allows explicit recovery for an individually malformed saved key while refusing reset of healthy readable pins", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const [id] = s.records.keys();
  if (!id) throw new Error("Synthetic pin missing");
  s.records.set(id, await s.encrypt({
    email: "alice@solace.test", publicKeyArmored: "SYNTHETIC malformed saved key",
    fingerprint: A, revision: 1, firstSeen: now,
  }, `mail-trust-record:v1:user-a:pin:${id}`));
  const problem = await problemOf(
    s.client.ensureRecipient("alice@solace.test", "PUBLIC-A"),
  );
  expect(problem).toMatchObject({
    kind: "unavailable",
    email: "alice@solace.test",
    resetAllowed: true,
  });
  await s.client.reset(problem);
  await expect(
    s.client.lookupVerificationKey("alice@solace.test"),
  ).resolves.toBeUndefined();
});

it("does not continue a reader approval after the account changes while its review is open", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const ciphertext = s.row;
  let current = true;
  const lookup = jest.fn(async () => "PUBLIC-B");
  await expect(
    reviewMailTrustSender({
      client: s.client,
      email: "alice@solace.test",
      lookup,
      isCurrent: () => current,
      review: async () => {
        current = false;
        return "approve";
      },
    }),
  ).rejects.toThrow("session changed");
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(s.row).toBe(ciphertext);
});

it.each(["older", "missing"])(
  "refetches a cached %s history once behind the shared highest revision",
  async (cached) => {
    const s = await setup();
    await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
    const old = s.row;
    const sibling = s.create("user-a", "first-device");
    await sibling.ensureRecipient("bob@solace.test", "PUBLIC-B");
    const writes = s.writes.mock.calls.length;
    s.reads.mockClear();
    s.reads.mockResolvedValueOnce({
      encryptedTrust: cached === "older" ? old : null,
    });
    await expect(
      s.client.lookupVerificationKey("bob@solace.test"),
    ).resolves.toBe("PUBLIC-B");
    expect(s.reads.mock.calls.map((call) => call[0])).toEqual([false, true]);
    expect(s.writes).toHaveBeenCalledTimes(writes);
  },
);
it("blocks an actual database restore by default and permits only reviewed exact-blob recovery above the saved revision", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const checkpoint = s.row;
  await s.client.ensureRecipient("bob@solace.test", "PUBLIC-B");
  const latest = s.row;
  s.row = checkpoint;
  const writes = s.writes.mock.calls.length;
  const problem = await problemOf(
    s.client.ensureRecipient("carol@solace.test", "PUBLIC-C"),
  );
  expect(problem).toMatchObject({
    kind: "rollback",
    expectedEncryptedTrust: checkpoint,
    resetAllowed: true,
  });
  expect(s.writes).toHaveBeenCalledTimes(writes);
  s.row = latest;
  await expect(s.client.reset(problem)).rejects.toMatchObject({
    problem: { kind: "review_changed" },
  });
  expect(s.row).toBe(latest);
  s.row = checkpoint;
  await s.client.reset(problem);
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({
    revision: 3,
    pins: [],
  });
  await expect(
    s.client.lookupVerificationKey("alice@solace.test"),
  ).resolves.toBeUndefined();
  await expect(
    s.client.ensureRecipient("carol@solace.test", "PUBLIC-C"),
  ).resolves.toBe("PUBLIC-C");
});
it("recovers explicitly when a fresh device reinitialized lost server history below an older device's anchor", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  await s.client.ensureRecipient("bob@solace.test", "PUBLIC-B");
  s.row = null;
  const fresh = s.create("user-a", "SYNTHETIC-fresh-device");
  await fresh.ensureRecipient("carol@solace.test", "PUBLIC-C");
  const reinitialized = s.row;
  const problem = await problemOf(
    s.client.lookupVerificationKey("carol@solace.test"),
  );
  expect(problem).toMatchObject({
    kind: "rollback",
    expectedEncryptedTrust: reinitialized,
  });
  await s.client.reset(problem);
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({
    revision: 3,
    pins: [],
  });
  await expect(
    fresh.lookupVerificationKey("carol@solace.test"),
  ).resolves.toBeUndefined();
  await expect(
    fresh.ensureRecipient("carol@solace.test", "PUBLIC-C"),
  ).resolves.toBe("PUBLIC-C");
});
it("refuses a rollback reset when current readable history is already at the highest seen revision", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  const saved = s.row;
  await expect(
    s.client.reset({
      kind: "rollback",
      expectedEncryptedTrust: saved,
      resetAllowed: true,
    }),
  ).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  expect(s.row).toBe(saved);
});

it("accepts a replacement the saved key certified for that address without review, and keeps the saved key for older mail", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  await expect(
    s.client.ensureRecipient("alice@solace.test", ROTATED_BY_A),
  ).resolves.toBe(ROTATED_BY_A);
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    `${ROTATED_BY_A}\nPUBLIC-A`,
  );
  const saved = s.row;
  s.writes.mockClear();
  await expect(
    s.client.verifySender("alice@solace.test", async () => ROTATED_BY_A),
  ).resolves.toEqual({
    senderPublicKeyArmored: `${ROTATED_BY_A}\nPUBLIC-A`,
    senderKeyTrustState: { kind: "pinned" },
  });
  expect(s.row).toBe(saved);
  expect(s.writes).not.toHaveBeenCalled();
  await expect(s.client.ensureRecipient("alice@solace.test", ROTATED_BY_A)).resolves.toBe(ROTATED_BY_A);
  expect(s.row).toBe(saved);
});

it("still stops a replacement certified for another address, or not certified at all", async () => {
  const s = await setup();
  await s.client.ensureRecipient("bob@solace.test", "PUBLIC-A");
  await expect(
    s.client.ensureRecipient("bob@solace.test", ROTATED_BY_A),
  ).rejects.toMatchObject({
    problem: { kind: "changed", oldFingerprint: A, newFingerprint: C },
  });
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  await expect(
    s.client.verifySender("alice@solace.test", async () => "PUBLIC-C"),
  ).resolves.toEqual({
    senderPublicKeyArmored: "PUBLIC-A",
    senderKeyTrustState: {
      kind: "key_changed",
      oldFingerprint: A,
      newFingerprint: C,
    },
  });
  expect(await s.client.lookupVerificationKey("bob@solace.test")).toBe(
    "PUBLIC-A",
  );
});

it("pins a first key as offered without asking for any certification", async () => {
  const s = await setup();
  await expect(
    s.client.ensureRecipient("alice@solace.test", ROTATED_BY_A),
  ).resolves.toBe(ROTATED_BY_A);
  expect(await s.client.lookupVerificationKey("alice@solace.test")).toBe(
    ROTATED_BY_A,
  );
});

it("checks a first-contact sender against the published key on read without saving it", async () => {
  const s = await setup();
  await expect(
    s.client.verifySender("carol@solace.test", async () => "PUBLIC-C"),
  ).resolves.toEqual({
    senderPublicKeyArmored: "PUBLIC-C",
    senderKeyTrustState: { kind: "unpinned" },
  });
  await expect(
    s.client.verifySender("carol@solace.test", async () => {
      throw new Error("Synthetic directory outage");
    }),
  ).resolves.toEqual({ senderKeyTrustState: { kind: "unpinned" } });
  expect(s.writes).not.toHaveBeenCalled();
  expect(await s.client.lookupVerificationKey("carol@solace.test")).toBeUndefined();
});

it("splits old history and saves an approved signer in one write, even on retry", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const key = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  const approve = jest.fn(async () => "approve" as const);
  s.row = "mt1." + await s.encrypt({
    version: 1, revision: 3,
    pins: [{ email: "alice@solace.test", publicKeyArmored: "PUBLIC-B", fingerprint: B, firstSeen: now, revision: 1 }],
  }, "mail-trust:v1:user-a");
  const old = s.row;
  const result = await s.client.verifyExternalSender(email, approve);
  expect(s.writes).not.toHaveBeenCalled();
  if (!result.reviewAttachedKey) throw new Error("Missing key review");
  expect(approve).not.toHaveBeenCalled();
  expect(s.row).toBe(old);
  s.writes.mockRejectedValueOnce({ statusCode: 400 });
  await expect(result.reviewAttachedKey(key)).rejects.toMatchObject({ statusCode: 400 });
  expect(s.row).toBe(old);
  expect(s.records.size).toBe(0);
  await expect(result.reviewAttachedKey(key)).resolves.toBe(true);
  expect(s.writes).toHaveBeenCalledTimes(2);
  expect(s.writes.mock.calls[1]?.[0].expectedEncryptedTrust).toBe(old);
  expect(s.records.size).toBe(2);
  expect(await s.decrypt(s.row, "mail-trust:v1:user-a")).toMatchObject({ version: 3, revision: 4 });
  expect(await s.create().lookupVerificationKey("alice@solace.test")).toBe("PUBLIC-B");
  expect((await s.create().verifyExternalSender(email)).senderPublicKeyArmored).toBe("PUBLIC-A");
});

it("refreshes a stale reference once when a second device replaces a record", async () => {
  const s = await setup();
  const email = "alice@solace.test";
  await s.client.ensureRecipient(email, "PUBLIC-A");
  const stale = s.row;
  await s.create().ensureRecipient(email, "PUBLIC-A-SUBKEY");
  s.reads.mockClear().mockResolvedValueOnce({ encryptedTrust: stale });
  expect(await s.create().lookupVerificationKey(email)).toBe("PUBLIC-A-SUBKEY");
  expect(s.reads.mock.calls).toEqual([[false], [true]]);
});

it("retries a missing outside signer once without falling back to an attached key", async () => {
  const s = await setup();
  const email = "outside@example.test";
  await s.client.reviewExternalSigner(email, { publicKeyArmored: "PUBLIC-A", fingerprint: A }, async () => "approve");
  s.records.clear();
  s.reads.mockClear();
  await expect(s.create().verifyExternalSender(email, async () => "approve")).rejects.toThrow(MailTrustBlockedError);
  expect(s.reads.mock.calls).toEqual([[false], [true]]);
});

it("checks an unsigned sender from the index without downloading their certificate", async () => {
  const s = await setup();
  const email = "outside@example.test";
  await s.client.reviewExternalSigner(email, { publicKeyArmored: "PUBLIC-A", fingerprint: A }, async () => "approve");
  const second = s.create();
  expect(await second.hasExternalSigner(email)).toBe(true);
  expect(await second.hasExternalSigner("other@example.test")).toBe(false);
  expect(s.readRecord).not.toHaveBeenCalled();
});

it("requires fresh approval to update or replace an outside key and rejects a concurrent change", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const first = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  const updated = { publicKeyArmored: "PUBLIC-A-SUBKEY", fingerprint: A };
  const next = { publicKeyArmored: "PUBLIC-B", fingerprint: B };
  const approve = jest.fn(async (_problem: MailTrustProblem) => "approve" as const);
  await s.client.reviewExternalSigner(email, first, approve);
  const cancel = await s.client.verifyExternalSender(email, async () => "cancel");
  expect(await cancel.reviewReplacement?.(next)).toBe(false);
  expect(s.writes).toHaveBeenCalledTimes(1);
  const stale = await s.client.verifyExternalSender(email, approve);
  const second = await s.create().verifyExternalSender(email, approve);
  expect(await second.reviewReplacement?.(updated)).toBe(true);
  expect(s.inspect).toHaveBeenCalledWith("PUBLIC-A-SUBKEY", "PUBLIC-A", "verify", email);
  await expect(stale.reviewReplacement?.(next)).rejects.toMatchObject({ problem: { kind: "review_changed" } });
  const current = await s.client.verifyExternalSender(email, approve);
  expect(current.senderPublicKeyArmored).toBe("PUBLIC-A-SUBKEY");
  expect(await current.reviewReplacement?.(next)).toBe(true);
  expect(approve).toHaveBeenLastCalledWith({
    kind: "trust_signer", email, oldFingerprint: A, newFingerprint: B,
  });
  expect((await s.create().verifyExternalSender(email)).senderPublicKeyArmored).toBe("PUBLIC-B");
  expect(s.records.size).toBe(1);
});

it("checks a previous signer without writing or offering to replace it", async () => {
  const s = await setup();
  const email = "outside@example.test";
  s.row = "mt1." + await s.encrypt({
    version: 2, revision: 3, pins: [],
    externalSigners: [{ email, publicKeyArmored: "PUBLIC-B", fingerprint: B }],
  }, "mail-trust:v1:user-a");
  const result = await s.client.verifyExternalSender(email, async () => "approve");
  expect(s.writes).not.toHaveBeenCalled();
  expect(result.senderPublicKeyArmored).toBe("PUBLIC-B");
  expect(result.reviewAttachedKey).toBeUndefined();
});

it("keeps the review available during a lookup outage and requires a fresh read before saving", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const key = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  const approve = jest.fn(async () => "approve" as const);
  s.reads.mockRejectedValueOnce({ statusCode: 503 });
  const result = await s.client.verifyExternalSender(email, approve);
  expect(result.senderKeyTrustState).toEqual({ kind: "unavailable", reason: "history" });
  expect(approve).not.toHaveBeenCalled();
  if (!result.reviewAttachedKey) throw new Error("Missing key review");
  s.reads.mockRejectedValueOnce({ statusCode: 503 });
  await expect(result.reviewAttachedKey(key)).rejects.toThrow();
  expect(approve).toHaveBeenCalledWith({ kind: "trust_signer", email, newFingerprint: A });
  expect(s.writes).not.toHaveBeenCalled();
  await expect(result.reviewAttachedKey(key)).resolves.toBe(true);
  expect(s.reads).toHaveBeenLastCalledWith(true);
  expect((await s.create().verifyExternalSender(email)).senderPublicKeyArmored).toBe("PUBLIC-A");
});

it("never replaces a previously saved signer or resets unreadable history after a failed lookup", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const approve = async () => "approve" as const;
  const key = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  await s.client.reviewExternalSigner(email, key, approve);
  s.reads.mockRejectedValueOnce({ statusCode: 503 });
  const pending = await s.client.verifyExternalSender(email, approve);
  if (!pending.reviewAttachedKey) throw new Error("Missing key review");
  await expect(pending.reviewAttachedKey({ publicKeyArmored: "PUBLIC-B", fingerprint: B })).rejects.toThrow();
  s.row = null;
  await expect(pending.reviewAttachedKey(key)).rejects.toThrow();
  s.row = "broken";
  await expect(pending.reviewAttachedKey(key)).rejects.toThrow();
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("only saves a reviewed external signer, separately from encryption keys, across devices", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const key = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  expect((await s.client.verifyExternalSender(email)).senderPublicKeyArmored).toBeUndefined();
  expect(await s.client.reviewExternalSigner(email, key, async () => "cancel")).toBe(false);
  expect(s.writes).not.toHaveBeenCalled();
  expect(await s.client.reviewExternalSigner(email, key, async (problem) => {
    expect(problem).toMatchObject({ kind: "trust_signer", email, newFingerprint: A });
    return "approve";
  })).toBe(true);
  expect(s.row).not.toContain(email);
  expect(s.row).not.toContain("PUBLIC-A");
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({
    version: 3, pins: [], externalSigners: [{ email, fingerprint: A, recordId: expect.any(String) }],
  });
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-B");
  expect(await s.create().verifyExternalSender(email.toUpperCase())).toEqual({
    senderPublicKeyArmored: "PUBLIC-A", senderKeyTrustState: { kind: "pinned" },
  });
  expect(await s.client.hasSavedKey([email])).toBe(false);
  expect(await s.client.hasSavedKey(["alice@solace.test"])).toBe(true);
  expect(await s.client.lookupVerificationKey(email)).toBeUndefined();
});

it("refuses a changed review, a concurrent replacement and approval after sign-out", async () => {
  const s = await setup();
  const email = "outside@example.test";
  const key = { publicKeyArmored: "PUBLIC-A", fingerprint: A };
  const approve = async () => "approve" as const;
  await expect(s.client.reviewExternalSigner(email, { ...key, fingerprint: B }, approve)).rejects.toThrow();
  expect(s.writes).not.toHaveBeenCalled();
  s.beforeWrite(async () => {
    await s.create().reviewExternalSigner(email, { publicKeyArmored: "PUBLIC-B", fingerprint: B }, approve);
  });
  await expect(s.client.reviewExternalSigner(email, key, approve)).rejects.toThrow();
  expect((await s.client.verifyExternalSender(email)).senderPublicKeyArmored).toBe("PUBLIC-B");
  const saved = s.row;
  await expect(s.client.reviewExternalSigner(email, key, approve)).rejects.toThrow();
  await expect(s.client.reviewExternalSigner("other@example.test", key, async () => {
    s.setCurrent(false);
    return "approve";
  })).rejects.toThrow();
  expect(s.row).toBe(saved);
});

it("fetches only one encrypted signer on another device and leaves unrelated records untouched", async () => {
  const s = await setup();
  const outside = "outside@example.test";
  await s.client.reviewExternalSigner(outside, { publicKeyArmored: "PUBLIC-A", fingerprint: A }, async () => "approve");
  const [signerId] = s.records.keys();
  if (!signerId) throw new Error("Missing record");
  const sealed = s.records.get(signerId);
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-B");
  expect(s.records.size).toBe(2);
  expect(s.records.get(signerId)).toBe(sealed);
  const update = s.writes.mock.calls[1]?.[0];
  expect(update?.records.filter((row) => row.encryptedRecord)).toHaveLength(1);
  expect(JSON.stringify(update)).not.toContain(sealed);
  expect(JSON.stringify(update)).not.toContain("PUBLIC-");
  expect(JSON.stringify(update)).not.toContain(outside);
  const index = await s.decrypt(s.row ?? "", "mail-trust:v1:user-a");
  expect(JSON.stringify(index)).not.toContain("publicKeyArmored");
  const second = s.create();
  expect(await second.hasSavedKey(["alice@solace.test"])).toBe(true);
  await second.verifyExternalSender("unknown@example.test");
  expect(s.readRecord).not.toHaveBeenCalled();
  expect((await second.verifyExternalSender(outside)).senderPublicKeyArmored).toBe("PUBLIC-A");
  expect(s.readRecord.mock.calls).toEqual([[signerId]]);
  expect(await second.lookupVerificationKey("alice@solace.test")).toBe("PUBLIC-B");
  expect(s.readRecord).toHaveBeenCalledTimes(2);
});

it("refuses a swapped, missing or replayed encrypted key under a different record id", async () => {
  const s = await setup();
  const address = "alice@solace.test";
  await s.client.ensureRecipient(address, "PUBLIC-A");
  const [prior] = s.records.values();
  await s.client.ensureRecipient(address, "PUBLIC-A-SUBKEY");
  const [id] = s.records.keys();
  if (!prior || !id) throw new Error("Missing synthetic record");
  s.records.set(id, prior);
  await expect(s.create().lookupVerificationKey(address)).rejects.toThrow();
  s.records.delete(id);
  await expect(s.create().ensureRecipient(address, "PUBLIC-B")).rejects.toThrow();
  expect(s.writes).toHaveBeenCalledTimes(2);
});

it("splits a development account's older ciphertext once and preserves earlier keys, approvals and revision", async () => {
  const s = await setup();
  const email = "alice@solace.test";
  const outside = "outside@example.test";
  s.row = "mt1." + await s.encrypt({
    version: 2, revision: 9,
    pins: [{ email, fingerprint: B, publicKeyArmored: "PUBLIC-B", revision: 2, firstSeen: now,
      previous: [{ fingerprint: A, publicKeyArmored: "PUBLIC-A" }] }],
    externalSigners: [{ email: outside, fingerprint: C, publicKeyArmored: "PUBLIC-C" }],
  }, "mail-trust:v1:user-a");
  const previous = s.row;
  expect(await s.client.lookupVerificationKey(email)).toBe("PUBLIC-B\nPUBLIC-A");
  expect(s.writes).not.toHaveBeenCalled();
  await s.client.ensureRecipient(email, "PUBLIC-B");
  expect(await s.create().lookupVerificationKey(email)).toBe("PUBLIC-B\nPUBLIC-A");
  expect(s.writes.mock.calls[0]?.[0].expectedEncryptedTrust).toBe(previous);
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({ version: 3, revision: 10 });
  expect(s.records.size).toBe(2);
  expect((await s.create().verifyExternalSender(outside)).senderPublicKeyArmored).toBe("PUBLIC-C");
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("keeps a large keyring out of the directory and reads one sender on another device", async () => {
  const s = await setup();
  const signers = Array.from({ length: 256 }, (_, i) => ({
    email: "sender" + i + "@example.test",
    fingerprint: A,
    publicKeyArmored: i === 255 ? "PUBLIC-A" : "x".repeat(3500),
  }));
  s.row = "mt1." + await s.encrypt({
    version: 2, revision: 1, pins: [], externalSigners: signers,
  }, "mail-trust:v1:user-a");
  const original = s.row;
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  expect(s.records.size).toBe(257);
  expect(s.row?.length).toBeLessThan(original.length / 10);
  expect(s.readRecord).not.toHaveBeenCalled();
  expect(JSON.stringify(s.writes.mock.calls[0]?.[0]).length).toBeLessThan(4_500_000);
  const known = await s.create().verifyExternalSender("sender255@example.test");
  expect(known.senderPublicKeyArmored).toBe("PUBLIC-A");
  expect(s.readRecord).toHaveBeenCalledTimes(1);
});

it("keeps the known revision if the server loses history during segmentation", async () => {
  const s = await setup();
  s.row = "mt1." + await s.encrypt({
    version: 1, revision: 7, pins: [],
  }, "mail-trust:v1:user-a");
  s.beforeWrite(async () => { s.row = null; });
  await expect(s.client.ensureRecipient("alice@solace.test", "PUBLIC-A")).rejects.toMatchObject({
    problem: { kind: "missing" },
  });
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("resolves competing attempts to split the same account without overwriting another device", async () => {
  const s = await setup();
  const email = "alice@solace.test";
  s.row = "mt1." + await s.encrypt({
    version: 1, revision: 1,
    pins: [{ email, fingerprint: A, publicKeyArmored: "PUBLIC-A", revision: 1, firstSeen: now }],
  }, "mail-trust:v1:user-a");
  s.beforeWrite(async () => {
    await s.create().ensureRecipient("bob@solace.test", "PUBLIC-B");
  });
  await s.client.ensureRecipient("carol@solace.test", "PUBLIC-C");
  expect(await s.client.lookupVerificationKey(email)).toBe("PUBLIC-A");
  expect(await s.client.lookupVerificationKey("bob@solace.test")).toBe("PUBLIC-B");
  expect(await s.client.lookupVerificationKey("carol@solace.test")).toBe("PUBLIC-C");
  expect(s.records.size).toBe(3);
  expect(await s.decrypt(s.row ?? "", "mail-trust:v1:user-a")).toMatchObject({ version: 3, revision: 3 });
});

it("never falls back to a directory key or silently resets when a sender record is unavailable", async () => {
  const s = await setup();
  const email = "alice@solace.test";
  await s.client.ensureRecipient(email, "PUBLIC-A");
  const lookup = jest.fn(async () => "PUBLIC-B");
  s.records.clear();
  expect(await s.create().verifySender(email, lookup)).toEqual({
    senderKeyTrustState: { kind: "unavailable", reason: "history" },
  });
  expect(lookup).not.toHaveBeenCalled();
  expect(s.writes).toHaveBeenCalledTimes(1);
});

it("does not accept an encrypted record after the account changes during its fetch", async () => {
  const s = await setup();
  await s.client.ensureRecipient("alice@solace.test", "PUBLIC-A");
  s.readRecord.mockImplementationOnce(async (id) => {
    s.setCurrent(false);
    return s.records.get(id) ?? "";
  });
  await expect(s.client.lookupVerificationKey("alice@solace.test")).rejects.toThrow("session changed");
});
