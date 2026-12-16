import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  subscribeSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
/** Native mail vault lifecycle: fetch the encrypted backup, unseal its passphrase with the E2EE key, decrypt PGP mail in-process. */
import * as openpgp from "openpgp";
import {
  clipMailText,
  getMailReadLimitNotice,
  MAX_MAIL_DISPLAY_CHARACTERS,
} from "@workspace/calendar-core/mail-mime-limits";
import {
  extractNestedPgpMimeCiphertext,
  parseMailMimeContent,
  type MailTextLimits,
  type ParsedMailContent,
} from "@workspace/calendar-core/mail-mime-parser";
import { createLogger } from "@workspace/logger";
import { mailApiService } from "@workspace/native-core/lib/api";
import { getActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import { subscribeMailKeyMigration } from "@workspace/native-core/lib/account-mail-migration";
import {
  assertMailVaultGeneration,
  hasPostQuantumMailSignatures,
  MAIL_PQ_SIGNED_VAULT_VERSION,
  mailVerificationKeys,
  updateMailVault,
} from "@workspace/calendar-core/mail-key-rotation";
import { readSenderPublicKeys } from "@workspace/calendar-core/mail-pgp-key-inspection";
import { API_BASE_URL } from "@workspace/native-core/lib/constants";
import {
  createEncryptedMailVault,
  unlockEncryptedMailVault,
  type UserKeyVault,
} from "./native-vault-crypto";
import {
  loadCachedPrivateKey,
  saveCachedPrivateKey,
} from "./mail-password-cache";
import { unwrapVaultSecret } from "./vault-secret";
import { extractPgpMimeCiphertextBlobId } from "./message-security";
import type {
  JmapAttachment,
  JmapBodyStructure,
  LabelDef,
  MailVaultKdfParams,
} from "./types";
import { looksLikeMimeMessage, decryptPgpMessageLayers, currentMailVerificationKeyIds, getErrorMessage, isApiError, MAX_PGP_DECRYPT_BYTES } from "@workspace/calendar-core";
import type { MailVaultBackup, MailTrustObservedKey, MailSenderKeyTrustState, PgpSignatureVerificationState } from "@workspace/calendar-core";
import {
  encryptMailForRecipients,
  type MailRecipientEncryptionInput,
} from "@workspace/calendar-core/mail-pgp-encryption";
import {
  resolveSignedMailContent,
  signMailDetached,
} from "@workspace/calendar-core/mail-pgp-signature";
import type { MailRuntime } from "./mail-runtime";

const log = createLogger("mail-crypto");
const KEY_MATERIAL_KDF: Partial<MailVaultKdfParams> = {
  memoryKiB: 8192,
  iterations: 1,
  parallelism: 1,
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MailDecryptResult = {
  attachedSenderKey?: MailTrustObservedKey;
  replacementSenderKey?: MailTrustObservedKey;
  reviewSigner?: () => Promise<boolean>;
  plaintext: string;
  rawMimeFallback?: boolean;
  /** The text or HTML is shorter than the message, so it must not be saved back as a draft. */
  truncated?: boolean;
  signatureVerificationLayers?: MailSignatureVerificationState[];
  senderKeyTrustState?: MailSenderKeyTrustState;
  /** HTML body, present after PGP/MIME decryption + MIME parse. */
  html?: string | null;
  /** Attachments extracted from decrypted PGP/MIME payload. */
  attachments?: JmapAttachment[];
  signatureVerificationState: MailSignatureVerificationState;
  hasVerifiedSignature: boolean;
  offlinePreviewOnly?: true;
};

export type MailSignatureVerificationState = PgpSignatureVerificationState;

type UnlockedVault = {
  vault: UserKeyVault;
  /** The passphrase that successfully unlocked this vault (key-material or password). */
  passphrase: string;
  /** The decrypted PGP private key, ready for message decryption. */
  privateKey: openpgp.PrivateKey;
  /** The current key first, then the keys mail was sealed to before the last rotation. */
  decryptionKeys: openpgp.PrivateKey[];
  /** The stored ciphertext the vault was opened from, which a vault write must replace. */
  stored: MailVaultBackup;
};

let cachedVault: UnlockedVault | null = null;
let vaultScope: SessionDataScope | null = null;
let vaultGeneration = 0;
let vaultRevision = 0;
let vaultLoadingPromise: Promise<UnlockedVault> | null = null;
let unlockGate: Promise<void> | null = null;
let openUnlockGate: (() => void) | null = null;

subscribeMailKeyMigration((userId) => {
  if (getActiveE2eeSession()?.userId !== userId) return;
  // Every launch reports an already-current account; dropping its vault would fail a label save or decrypt in flight.
  if (cachedVault && cachedVault.vault.vaultVersion >= MAIL_PQ_SIGNED_VAULT_VERSION) return;
  vaultRevision += 1;
  cachedVault = null;
  vaultLoadingPromise = null;
  vaultScope = null;
});

export function isMailVaultCurrent(vault: UnlockedVault): boolean {
  return cachedVault === vault;
}

/** Warm starts render mail before the E2EE session exists; unlocks wait for it instead of failing. */
export function holdVaultUnlock(): void {
  if (unlockGate) return;
  unlockGate = new Promise<void>((resolve) => {
    openUnlockGate = resolve;
  });
}

export function releaseVaultUnlock(): void {
  openUnlockGate?.();
  openUnlockGate = null;
  unlockGate = null;
}

/** Clears the in-memory vault cache; call on sign-out or when the vault must reload. */
export function clearVaultCache(): void {
  log.debug("[mail-crypto] clearVaultCache: clearing in-memory vault cache");
  vaultGeneration += 1;
  cachedVault = null;
  vaultScope = null;
  vaultLoadingPromise = null;
  releaseVaultUnlock();
}

// ---------------------------------------------------------------------------
// Vault unlock helpers
// ---------------------------------------------------------------------------

/** Decrypts the vault's PGP private key and caches the unprotected key so later sessions skip the ~14 s Hermes S2K. */
async function decryptVaultPrivateKey(
  vault: UserKeyVault,
  passphrase: string,
  scope: SessionDataScope | null,
): Promise<openpgp.PrivateKey> {
  log.debug("[mail-crypto] decryptVaultPrivateKey: reading private key");

  let privateKey: openpgp.PrivateKey;
  try {
    privateKey = await openpgp.readPrivateKey({
      armoredKey: vault.encryptedPrivateKeyArmored,
    });
  } catch (err) {
    throw new Error(
      `Failed to parse PGP private key from vault: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!privateKey.isDecrypted()) {
    log.debug("[mail-crypto] decryptVaultPrivateKey: private key is encrypted, decrypting...");
    try {
      privateKey = await openpgp.decryptKey({ privateKey, passphrase });
    } catch (err) {
      throw new Error(
        `Failed to decrypt PGP private key: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // Cache the unprotected key so we skip S2K on the next app session.
    saveCachedPrivateKey(privateKey.armor(), scope).catch(() => {});
  } else {
    log.debug("[mail-crypto] decryptVaultPrivateKey: private key is already decrypted (no passphrase needed)");
  }

  log.debug("[mail-crypto] decryptVaultPrivateKey: private key ready");
  return privateKey;
}

async function loadCachedPrivateKeyForVault(
  vault: UserKeyVault,
): Promise<openpgp.PrivateKey | null> {
  const cachedArmored = await loadCachedPrivateKey();
  if (!cachedArmored) {
    return null;
  }

  try {
    const candidate = await openpgp.readPrivateKey({ armoredKey: cachedArmored });
    if (
      candidate.isDecrypted() &&
      candidate.getFingerprint().toUpperCase() ===
      vault.publicKeyFingerprint.toUpperCase()
    ) {
      log.debug(
        "[mail-crypto] loadCachedPrivateKeyForVault: using cached decrypted private key",
      );
      return candidate;
    }

    log.debug(
      "[mail-crypto] loadCachedPrivateKeyForVault: cached key fingerprint mismatch or not decrypted",
    );
    return null;
  } catch {
    log.warn("[mail-crypto] loadCachedPrivateKeyForVault: cached key unreadable");
    return null;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Loads and caches the vault for the session; the passphrase is sealed to the E2EE key, so it only works signed in. */
export async function ensureVaultLoaded(
  runtime: MailRuntime,
): Promise<UnlockedVault> {
  const scope = captureSessionDataScope();
  const generation = vaultGeneration;
  const revision = vaultRevision;
  const current = () =>
    isSessionDataScopeCurrent(scope) && generation === vaultGeneration;
  if (!current()) throw new Error("The mail session ended.");
  if (cachedVault && vaultScope === scope) return cachedVault;
  if (unlockGate) await unlockGate;
  if (!current()) throw new Error("The mail session ended.");
  if (cachedVault && vaultScope === scope) return cachedVault;
  if (vaultLoadingPromise && vaultScope === scope) return vaultLoadingPromise;
  vaultScope = scope;
  const load = doLoadVault(runtime, scope).then((vault) => {
    if (!current()) throw new Error("The mail session ended.");
    if (revision !== vaultRevision) return ensureVaultLoaded(runtime);
    cachedVault = vault;
    return vault;
  });
  vaultLoadingPromise = load;
  return load.catch((error: unknown) => {
    if (vaultLoadingPromise === load) vaultLoadingPromise = null;
    throw error;
  });
}

async function doLoadVault(
  runtime: MailRuntime,
  scope: SessionDataScope | null,
): Promise<UnlockedVault> {
  log.debug(
    "[mail-crypto] doLoadVault: starting vault load, backendBaseUrl=%s",
    API_BASE_URL,
  );

  log.debug("[mail-crypto] doLoadVault: step 1 — fetching vault backup");
  let backup: MailVaultBackup;
  try {
    backup = await mailApiService.getAccountVaultBackup();
  } catch (err) {
    throw new Error(
      `Could not load vault backup: ${getErrorMessage(err, "the request failed.")}`,
    );
  }

  if (backup.kdf !== "argon2id") {
    log.warn(
      "[mail-crypto] doLoadVault: unexpected KDF: %s (expected argon2id)",
      backup.kdf,
    );
  }

  log.debug(
    "[mail-crypto] doLoadVault: kdfParams memoryKiB=%d iterations=%d parallelism=%d",
    backup.kdfParams.memoryKiB,
    backup.kdfParams.iterations,
    backup.kdfParams.parallelism,
  );

  if (!backup.wrappedSecret) {
    throw new Error(
      "This mail vault is not sealed to your encryption key and cannot be opened.",
    );
  }
  const sealedSecret = await unwrapVaultSecret(
    backup.wrappedSecret,
    backup.vaultVersion,
  );
  if (!sealedSecret) {
    throw new Error(
      "Mail vault could not be unlocked on this device. Make sure you are signed in so your encryption keys are available, then try again.",
    );
  }

  try {
    const opened = {
      vault: await unlockEncryptedMailVault(
        backup.encryptedVaultB64,
        sealedSecret,
        backup.kdfParams,
      ),
      passphrase: sealedSecret,
      stored: backup,
    };
    const { vault, passphrase } = opened;
    assertMailVaultGeneration(backup.vaultVersion, vault);
    const [privateKey, previousKeys] = await Promise.all([
      loadCachedPrivateKeyForVault(vault).then(
        (cached) => cached ?? decryptVaultPrivateKey(vault, passphrase, scope),
      ),
      Promise.all(
        (vault.previousKeys ?? []).map(async (key) =>
          openpgp.decryptKey({
            privateKey: await openpgp.readPrivateKey({ armoredKey: key.privateKeyArmored }),
            passphrase,
          }),
        ),
      ),
    ]);

    log.debug("[mail-crypto] doLoadVault: SUCCESS via sealed vault secret");
    return {
      vault,
      passphrase,
      privateKey,
      decryptionKeys: [privateKey, ...previousKeys],
      stored: { ...opened.stored, email: backup.email },
    };
  } catch (err) {
    log.warn("[mail-crypto] doLoadVault: sealed-secret unlock failed");
    throw err;
  }
}

/** The bounded body of a decrypt result; without a text part the start of the source stands in for it. */
function decryptedContentFields(
  source: string,
  parsed: ParsedMailContent | null,
): Pick<MailDecryptResult, "plaintext" | "rawMimeFallback" | "truncated" | "html" | "attachments"> {
  const text = parsed ? parsed.text : null;
  const truncated =
    Boolean(parsed?.truncated) ||
    (text === null && source.length > MAX_MAIL_DISPLAY_CHARACTERS);
  return {
    plaintext: text ?? clipMailText(source, MAX_MAIL_DISPLAY_CHARACTERS),
    ...(text === null ? { rawMimeFallback: true } : {}),
    ...(truncated ? { truncated: true } : {}),
    html: parsed ? parsed.html : null,
    attachments: (parsed ? parsed.attachments : []).map((attachment) => ({
      name: attachment.filename ?? "attachment",
      type: attachment.mimeType,
      size: attachment.content.byteLength,
      content: attachment.content,
    })),
  };
}

/** Decrypts an armored PGP mail body with the vault key; throws when no passphrase can unlock the vault. */
export async function decryptMailMessage(
  runtime: MailRuntime,
  messageId: string,
  armoredMessage: string,
  senderPublicKeyArmored?: string,
  limits?: MailTextLimits,
  senderEmail?: string,
  senderIsSelf = false,
): Promise<MailDecryptResult> {
  log.debug("[mail-crypto] decryptMailMessage: start id=%s armoredLength=%d", messageId, armoredMessage.length);
  const result = await decryptArmoredMessage(runtime, messageId, armoredMessage, senderPublicKeyArmored, senderEmail, senderIsSelf);
  if (!looksLikeMimeMessage(result.plaintext)) {
    log.debug(
      "[mail-crypto] decryptMailMessage: SUCCESS id=%s plaintext=%db sigState=%s",
      messageId,
      result.plaintext.length,
      result.signatureVerificationState,
    );
    return {
      ...result,
      plaintext: clipMailText(result.plaintext, MAX_MAIL_DISPLAY_CHARACTERS),
      ...(result.plaintext.length > MAX_MAIL_DISPLAY_CHARACTERS
        ? { truncated: true }
        : {}),
    };
  }

  const parsed = parseMailMimeContent(result.plaintext, limits);
  log.debug(
    "[mail-crypto] decryptMailMessage: parsed inline MIME text=%s html=%s id=%s",
    parsed.text ? "yes" : "no",
    parsed.html ? "yes" : "no",
    messageId,
  );
  return { ...result, ...decryptedContentFields(result.plaintext, parsed) };
}

/** Encrypts a plaintext body for the recipient keys; callers add the sender key so sent mail stays readable here. */
export async function encryptForRecipients(
  input: MailRecipientEncryptionInput,
): Promise<{ armoredMessage: string }> {
  const vault = cachedVault;
  if (!vault) {
    throw new Error("Mail vault is not loaded on this device.");
  }
  if (!hasPostQuantumMailSignatures(vault.privateKey))
    throw new Error("Upgrade your mail encryption before sending.");
  return encryptMailForRecipients(
    { ...input, requirePostQuantum: true },
    { signingKey: vault.privateKey, isCurrent: () => cachedVault === vault },
    openpgp,
  );
}

/** A detached signature with the vault key over exactly `data`, for PGP/MIME signed mail. */
export function signDetached(input: { data: string }): Promise<{ armoredSignature: string; micalg: string }> {
  const vault = cachedVault;
  if (!vault) {
    return Promise.reject(new Error("Mail vault is not loaded on this device."));
  }
  if (!hasPostQuantumMailSignatures(vault.privateKey))
    return Promise.reject(new Error("Upgrade your mail encryption before signing."));
  return signMailDetached(
    input,
    { signingKey: vault.privateKey, isCurrent: () => cachedVault === vault },
    openpgp,
  );
}

/** Verify a readable JMAP message over its original MIME entity and display only the part that was checked. */
export async function readSignedMessage(
  runtime: MailRuntime,
  rawMime: string,
  senderEmail: string | undefined,
  senderPublicKeyArmored: string | undefined,
  senderIsSelf: boolean,
): Promise<MailDecryptResult> {
  const vault = senderIsSelf ? await ensureVaultLoaded(runtime) : null;
  const signed = await resolveSignedMailContent<openpgp.Key, openpgp.Message<Uint8Array>, openpgp.Signature>({
    plaintext: rawMime,
    signatureVerificationState: "not_signed",
    senderEmail,
    senderPublicKeyArmored,
    ownKeys: vault?.decryptionKeys.map((key) => key.toPublic()),
  }, openpgp);
  if (vault && !isMailVaultCurrent(vault)) throw new Error("Mail encryption session changed.");
  const parsed = parseMailMimeContent(signed.plaintext);
  if (!parsed || (parsed.text === null && parsed.html === null)) throw new Error("Cannot verify MIME content.");
  // A read-only signed message can have just HTML. Never display raw MIME as its text preview.
  return { ...signed, ...decryptedContentFields(signed.plaintext, { ...parsed, text: parsed.text ?? "" }) };
}

/** Decrypts an RFC 3156 PGP/MIME message: ciphertext lives in `bodyStructure.subParts[1]`, body is read by the shared MIME parser. */
export async function decryptPgpMimeMessage(
  runtime: MailRuntime,
  messageId: string,
  bodyStructure: JmapBodyStructure | undefined,
  senderPublicKeyArmored?: string,
  limits?: MailTextLimits,
  senderEmail?: string,
  senderIsSelf = false,
): Promise<MailDecryptResult> {
  log.debug("[mail-crypto] decryptPgpMimeMessage: start id=%s", messageId);

  // Step 1: locate the ciphertext blob
  const blobId = extractPgpMimeCiphertextBlobId(bodyStructure);
  if (!blobId) {
    throw new Error(
      `[mail-crypto] id=${messageId}: Could not locate PGP/MIME ciphertext blob in bodyStructure`,
    );
  }
  log.debug("[mail-crypto] decryptPgpMimeMessage: blobId=%s id=%s", blobId, messageId);

  // Step 2: fetch armored ciphertext from JMAP
  let armoredMessage: string;
  try {
    armoredMessage = await runtime.client.getBlobAsText(runtime.session, blobId);
    log.debug(
      "[mail-crypto] decryptPgpMimeMessage: fetched blob length=%d id=%s",
      armoredMessage.length,
      messageId,
    );
  } catch (err) {
    throw new Error(
      `[mail-crypto] id=${messageId}: Failed to fetch PGP/MIME ciphertext blob: ` +
      (err instanceof Error ? err.message : String(err)),
    );
  }

  // Steps 3–4: decrypt PGP + check signatures (shared with inline path)
  const pgpResult = await decryptArmoredMessage(runtime, messageId, armoredMessage, senderPublicKeyArmored, senderEmail, senderIsSelf);

  // Step 5: parse decrypted MIME body with the native MIME parser
  log.debug(
    "[mail-crypto] decryptPgpMimeMessage: parsing MIME body length=%d id=%s",
    pgpResult.plaintext.length,
    messageId,
  );
  let parsed: ParsedMailContent | null = null;
  try {
    parsed = parseMailMimeContent(pgpResult.plaintext, limits);
    log.debug(
      "[mail-crypto] decryptPgpMimeMessage: MIME parsed text=%s html=%s attachments=%d id=%s",
      parsed.text != null ? `${parsed.text.length}b` : "null",
      parsed.html != null ? `${parsed.html.length}b` : "null",
      parsed.attachments.length,
      messageId,
    );
  } catch (err) {
    if (getMailReadLimitNotice(err)) throw err;
    log.warn(
      "[mail-crypto] decryptPgpMimeMessage: MIME parse failed, using raw plaintext id=%s: %s",
      messageId,
      err instanceof Error ? err.message : String(err),
    );
  }

  return {
    ...decryptedContentFields(pgpResult.plaintext, parsed),
    ...(parsed && pgpResult.attachedSenderKey ? { attachedSenderKey: pgpResult.attachedSenderKey } : {}),
    ...(parsed && pgpResult.replacementSenderKey ? { replacementSenderKey: pgpResult.replacementSenderKey } : {}),
    signatureVerificationLayers: pgpResult.signatureVerificationLayers,
    signatureVerificationState: pgpResult.signatureVerificationState,
    hasVerifiedSignature: pgpResult.hasVerifiedSignature,
  };
}

// ---------------------------------------------------------------------------
// Shared PGP decrypt core
// ---------------------------------------------------------------------------

/** Decrypts an armored PGP message with the vault key and returns raw plaintext, shared by the inline and PGP/MIME paths. */
async function decryptArmoredMessage(
  runtime: MailRuntime,
  messageId: string,
  armoredMessage: string,
  senderPublicKeyArmored?: string,
  senderEmail?: string,
  /** Set only when the sender resolved as this account, which alone may verify with its earlier keys. */
  senderIsSelf = false,
): Promise<MailDecryptResult> {
  let unlockedVault: UnlockedVault;
  try {
    unlockedVault = await ensureVaultLoaded(runtime);
  } catch (err) {
    log.error("[mail-crypto] decryptArmoredMessage: vault unlock failed");
    throw err;
  }

  let senderKeys: openpgp.Key[] | undefined;
  if (senderPublicKeyArmored) {
    try {
      senderKeys = await readSenderPublicKeys(senderPublicKeyArmored, openpgp.readKey);
    } catch {
      log.warn("[mail-crypto] decryptArmoredMessage: could not parse sender public key id=%s", messageId);
    }
  }

  const verificationKeys = mailVerificationKeys(senderKeys, unlockedVault.decryptionKeys, senderIsSelf);

  if (!isMailVaultCurrent(unlockedVault)) throw new Error("Mail encryption session changed.");
  const decrypt = (keys: typeof verificationKeys) => decryptPgpMessageLayers({
    armoredMessage,
    currentVerificationKeyIds: currentMailVerificationKeyIds(keys),
    extractMimeCiphertext: extractNestedPgpMimeCiphertext,
    decryptLayer: async (currentArmored) => {
      const decrypted = await openpgp.decrypt({
        message: await openpgp.readMessage({ armoredMessage: currentArmored, config: { maxDecompressedMessageSize: MAX_PGP_DECRYPT_BYTES } }),
        decryptionKeys: unlockedVault.decryptionKeys,
        verificationKeys: keys,
        config: { maxDecompressedMessageSize: MAX_PGP_DECRYPT_BYTES },
      });
      return {
        plaintext: typeof decrypted.data === "string" ? decrypted.data : new TextDecoder().decode(decrypted.data),
        signatures: decrypted.signatures,
        hasVerificationKey: Boolean(keys),
      };
    },
  });
  const result = await decrypt(verificationKeys);
  const signed = await resolveSignedMailContent<openpgp.Key, openpgp.Message<Uint8Array>, openpgp.Signature>(
    {
      ...result,
      recheckEncrypted: decrypt,
      senderEmail,
      senderPublicKeyArmored,
      ownKeys: Array.isArray(verificationKeys) ? verificationKeys : undefined,
    },
    openpgp,
  );
  if (!isMailVaultCurrent(unlockedVault)) throw new Error("Mail encryption session changed.");
  return { ...result, ...signed };
}

/** True while the vault is unlocked in memory; drives lock indicators in the UI. */
export function isVaultLoaded(): boolean {
  return cachedVault !== null;
}

/** Fingerprint of the loaded vault's public key, or `null` while the vault is locked. */
export function getLoadedVaultFingerprint(): string | null {
  return cachedVault?.vault.publicKeyFingerprint ?? null;
}

/** Returns label definitions from the in-memory vault, or `[]` if not loaded. */
export function getVaultLabels(): LabelDef[] {
  return cachedVault?.vault.labels ?? [];
}

/** Saves label definitions over the vault this device read; a conflict reopens the stored vault so its keys and history are kept. */
export async function saveVaultLabels(
  change: (labels: LabelDef[]) => LabelDef[],
): Promise<LabelDef[]> {
  const current = cachedVault;
  if (!current) {
    throw new Error("Mail vault is not loaded");
  }
  const saved = await updateMailVault({
    opened: { vault: current.vault, passphrase: current.passphrase, stored: current.stored },
    update: (vault) => ({ ...vault, labels: change(vault.labels ?? []) }),
    seal: (vault, passphrase) =>
      createEncryptedMailVault(
        vault,
        passphrase,
        vault.kdfParams ? { ...vault.kdfParams } : KEY_MATERIAL_KDF,
      ),
    write: (request) => mailApiService.upsertAccountVaultBackup(request),
    reopen: async () => {
      const backup = await mailApiService.getAccountVaultBackup();
      const secret = backup.wrappedSecret
        ? await unwrapVaultSecret(backup.wrappedSecret, backup.vaultVersion)
        : null;
      if (!secret) throw new Error("Mail vault could not be reopened.");
      const vault = await unlockEncryptedMailVault(backup.encryptedVaultB64, secret, backup.kdfParams);
      assertMailVaultGeneration(backup.vaultVersion, vault);
      if (vault.publicKeyFingerprint !== current.vault.publicKeyFingerprint)
        throw new Error("Your mail keys changed on another device. Reopen Mail and try again.");
      return { vault, passphrase: secret, stored: backup };
    },
    isConflict: (error) => isApiError(error) && error.statusCode === 409,
    isCurrent: () => cachedVault === current,
  });
  cachedVault = {
    ...current,
    vault: saved.vault,
    passphrase: saved.passphrase,
    stored: { ...saved.stored, email: current.stored.email },
  };
  return saved.vault.labels ?? [];
}

subscribeSessionDataScope(() => {
  if (!isSessionDataScopeCurrent(vaultScope)) clearVaultCache();
});
