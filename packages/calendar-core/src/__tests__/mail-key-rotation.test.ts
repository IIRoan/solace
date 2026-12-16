import {
  assertMailVaultGeneration,
  canOpenMailVaultSecret,
  isPostQuantumMailKey,
  hasPostQuantumMailSignatures,
  supportsPostQuantumMailKeys,
  updateMailVault,
  type OpenedMailVault,
  type SealedMailVault,
} from "../mail-key-rotation";
import type { MailVaultFixture } from "../../test-fixtures/mail-key-history";

type Vault = MailVaultFixture & { labels: string[] };

it("recognizes v6 hybrid signatures while preserving the previous confidentiality profile", () => {
  const signed = {
    keyPacket: { version: 6, algorithm: 30 },
    subkeys: [{ keyPacket: { algorithm: 35 } }],
  };
  const previous = {
    keyPacket: { version: 4, algorithm: 27 },
    subkeys: [{ keyPacket: { algorithm: 35 } }],
  };
  expect(isPostQuantumMailKey(signed)).toBe(true);
  expect(hasPostQuantumMailSignatures(signed)).toBe(true);
  expect(isPostQuantumMailKey(previous)).toBe(true);
  expect(hasPostQuantumMailSignatures(previous)).toBe(false);
  expect(
    isPostQuantumMailKey({
      ...signed,
      keyPacket: { version: 4, algorithm: 30 },
    }),
  ).toBe(false);
  expect(
    isPostQuantumMailKey({
      ...signed,
      subkeys: [...signed.subkeys, { keyPacket: { algorithm: 25 } }],
    }),
  ).toBe(false);
});

it("refuses a stored vault relabeled as another signing generation", () => {
  expect(() => assertMailVaultGeneration(2, { vaultVersion: 3 })).toThrow();
  expect(() => assertMailVaultGeneration(3, { vaultVersion: 2 })).toThrow();
  expect(() => assertMailVaultGeneration(3, { vaultVersion: 3 })).not.toThrow();
});

function opened(): OpenedMailVault<Vault> {
  return {
    vault: {
      publicKeyArmored: "current-public-key",
      publicKeyFingerprint: "CURRENT",
      encryptedPrivateKeyArmored: "current-private-key",
      vaultVersion: 3,
      createdAt: "2026-01-01T00:00:00.000Z",
      labels: ["existing-label"],
    },
    passphrase: "test-secret",
    stored: {
      vaultVersion: 3,
      encryptedVaultB64: "vault-ciphertext",
      kdf: "argon2id",
      kdfParams: {
        saltB64: "test-salt",
        memoryKiB: 65536,
        iterations: 3,
        parallelism: 4,
      },
      wrappedSecret: "current-secret-seal",
      wrapAlgorithm: "e2ee-account-key-v2",
    },
  };
}

async function seal(): Promise<SealedMailVault> {
  const { kdf, kdfParams } = opened().stored;
  return { encryptedVaultB64: "changed-vault-ciphertext", kdf, kdfParams };
}

it("requires a crypto engine that supports the standard algorithm", () => {
  expect(
    supportsPostQuantumMailKeys({ enums: { publicKey: { x25519: 25 } } }),
  ).toBe(false);
  expect(
    supportsPostQuantumMailKeys({
      enums: { publicKey: { standardHybrid: 35 } },
    }),
  ).toBe(true);
});

it.each([1, 2])(
  "never rewrites an older vault v%i on a label change",
  async (version) => {
    const base = opened();
    const seal = jest.fn(async () => base.stored);
    const write = jest.fn(async () => undefined);
    await expect(
      updateMailVault({
        opened: {
          ...base,
          stored: { ...base.stored, vaultVersion: version },
          vault: { ...base.vault, vaultVersion: version },
        },
        update: (vault) => ({ ...vault, labels: ["changed"] }),
        seal,
        write,
        reopen: async () => base,
        isConflict: () => false,
        isCurrent: () => true,
      }),
    ).rejects.toThrow("current mail vault");
    expect(seal).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  },
);

it("refetches on a label-save conflict and preserves a key rotated by another device", async () => {
  const stale = opened();
  const current = opened();
  current.vault.publicKeyFingerprint = "NEW";
  current.vault.previousKeys = [
    { publicKeyFingerprint: "CURRENT", privateKeyArmored: "retained-key" },
  ];
  current.stored.encryptedVaultB64 = "new-vault-ciphertext";
  const conflict = new Error("vault changed");
  const write = jest
    .fn(
      async (
        _request: SealedMailVault & {
          vaultVersion: number;
          expectedEncryptedVaultB64: string;
        },
      ) => undefined,
    )
    .mockRejectedValueOnce(conflict);
  const reopen = jest.fn(async () => current);
  const updated = await updateMailVault({
    opened: stale,
    update: (vault) => ({ ...vault, labels: [...vault.labels, "new-label"] }),
    seal,
    write,
    reopen,
    isConflict: (error) => error === conflict,
    isCurrent: () => true,
  });
  expect(reopen).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({
      vaultVersion: 3,
      expectedEncryptedVaultB64: "new-vault-ciphertext",
    }),
  );
  expect(updated.vault.publicKeyFingerprint).toBe("NEW");
  expect(updated.vault.previousKeys).toEqual(current.vault.previousKeys);
  expect(updated.vault.labels).toEqual(["existing-label", "new-label"]);
});

it("checks the vault generation again after a label conflict", async () => {
  const previous = opened();
  previous.vault.vaultVersion = 2;
  previous.stored.vaultVersion = 2;
  const conflict = new Error("vault changed");
  const write = jest.fn(async () => {
    throw conflict;
  });
  await expect(
    updateMailVault({
      opened: opened(),
      update: (vault) => ({ ...vault, labels: ["changed"] }),
      seal,
      write,
      reopen: async () => previous,
      isConflict: (error) => error === conflict,
      isCurrent: () => true,
    }),
  ).rejects.toThrow("current mail vault");
  expect(write).toHaveBeenCalledTimes(1);
});

it("stops a label save after sign-out without replacing the stored vault", async () => {
  const original = opened();
  const write = jest.fn(async () => undefined);
  let current = true;
  await expect(
    updateMailVault({
      opened: original,
      update: (vault) => ({ ...vault, labels: ["changed"] }),
      seal: async () => {
        current = false;
        return seal();
      },
      write,
      reopen: async () => original,
      isConflict: () => false,
      isCurrent: () => current,
    }),
  ).rejects.toThrow("session changed");
  expect(write).not.toHaveBeenCalled();
});

it("bounds repeated label conflicts and immediately surfaces other failures", async () => {
  const original = opened();
  const failure = new Error("storage unavailable");
  for (const conflict of [false, true]) {
    const write = jest.fn(async () => {
      throw failure;
    });
    await expect(
      updateMailVault({
        opened: original,
        update: (vault) => ({ ...vault, labels: ["changed"] }),
        seal,
        write,
        reopen: async () => original,
        isConflict: () => conflict,
        isCurrent: () => true,
      }),
    ).rejects.toBe(failure);
    expect(write).toHaveBeenCalledTimes(conflict ? 3 : 1);
  }
});

it("rejects late save results after the account changes", async () => {
  const pending = opened();
  let current = true;
  await expect(
    updateMailVault({
      opened: pending,
      update: (vault) => ({ ...vault, labels: ["changed"] }),
      seal,
      write: async () => {
        current = false;
      },
      reopen: async () => pending,
      isConflict: () => false,
      isCurrent: () => current,
    }),
  ).rejects.toThrow("session changed");
});

function keyShape(version: number, primary: number, subkeys: number[]) {
  return {
    keyPacket: { version, algorithm: primary },
    subkeys: subkeys.map((algorithm) => ({ keyPacket: { algorithm } })),
  };
}

test("accepts only the generated v4 Ed25519 key with one ML-KEM-768+X25519 subkey", () => {
  expect(isPostQuantumMailKey(keyShape(4, 27, [35]))).toBe(true);
  expect(isPostQuantumMailKey(keyShape(4, 27, [35, 25]))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(4, 27, [35, 35]))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(4, 27, []))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(4, 22, [35]))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(4, 1, [35]))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(6, 27, [35]))).toBe(false);
  expect(isPostQuantumMailKey(keyShape(4, 35, []))).toBe(false);
});

test("opens a version 2 vault secret only under the current version 2 account key", () => {
  expect(
    canOpenMailVaultSecret({
      vaultVersion: 2,
      wrapperVersion: 2,
      accountKeyVersion: 2,
    }),
  ).toBe(true);
  expect(
    canOpenMailVaultSecret({
      vaultVersion: 2,
      wrapperVersion: 1,
      accountKeyVersion: 2,
    }),
  ).toBe(false);
  expect(
    canOpenMailVaultSecret({
      vaultVersion: 2,
      wrapperVersion: 2,
      accountKeyVersion: 1,
    }),
  ).toBe(false);
  expect(
    canOpenMailVaultSecret({
      vaultVersion: 1,
      wrapperVersion: 1,
      accountKeyVersion: 2,
    }),
  ).toBe(true);
});

test("refuses a vault whose stored record claims another generation", () => {
  expect(() => assertMailVaultGeneration(2, { vaultVersion: 2 })).not.toThrow();
  expect(() => assertMailVaultGeneration(1, { vaultVersion: 1 })).not.toThrow();
  expect(() => assertMailVaultGeneration(1, { vaultVersion: 2 })).toThrow(
    "does not match",
  );
  expect(() => assertMailVaultGeneration(2, { vaultVersion: 1 })).toThrow(
    "does not match",
  );
});
