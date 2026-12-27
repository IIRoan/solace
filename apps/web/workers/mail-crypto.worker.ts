import {
  inspectMailPublicKey,
  readSenderPublicKeys,
} from "@workspace/calendar-core/mail-pgp-key-inspection";
import * as openpgp from "openpgp";
import { deriveVaultKeyB64 } from "@/lib/mail/vault-kdf";
import {
  decryptMailLayers,
} from "@workspace/calendar-core/mail-pgp-layers";
import {
  clipMailText,
  getMailReadLimitNotice,
  MAX_MAIL_DISPLAY_CHARACTERS,
} from "@workspace/calendar-core/mail-mime-limits";
import {
  decodeMailPlaintext,
  extractNestedPgpMimeCiphertext,
  MAIL_DRAFT_TEXT_LIMITS,
  parseDecryptedMailContent,
  type ParsedMailContent,
} from "@workspace/calendar-core/mail-mime-parser";
import { resolveSignedMailContent } from "@workspace/calendar-core/mail-pgp-signature";
import { readMailKeyUse } from "@workspace/calendar-core/mail-key-use";
import type { MailDecryptResult, MailVaultKdfParams } from "@/lib/mail/types";

import {
  generatePostQuantumMailKey,
  mailVerificationKeys,
} from "@workspace/calendar-core/mail-key-rotation";

import {
  clearActiveMailVault,
  encryptForRecipients,
  getActiveMailDecryptionKeys,
  getActiveMailPrivateKey,
  loadActiveMailVault,
  signDetached,
} from "@/lib/mail/mail-encryption-engine";

async function handleGenerateKeyPair(payload: {
  name: string;
  email: string;
  privateKeyPassphrase: string;
}) {
  const userIDs = [{ name: payload.name, email: payload.email }];
  const { privateKey, publicKey } = await generatePostQuantumMailKey(
    { userIDs, passphrase: payload.privateKeyPassphrase },
    openpgp,
  );

  const fingerprint = (await openpgp.readKey({ armoredKey: publicKey }))
    .getFingerprint()
    .toUpperCase();

  return {
    publicKeyArmored: publicKey,
    privateKeyArmored: privateKey,
    fingerprint,
  };
}

/** Parsed here so the page receives bounded content and never the whole decrypted message. */
function readDecryptedContent(plaintext: string, editable: boolean) {
  let parsed: ParsedMailContent | null = null;
  try {
    parsed = parseDecryptedMailContent(
      plaintext,
      editable ? MAIL_DRAFT_TEXT_LIMITS : undefined,
    );
  } catch (error) {
    if (getMailReadLimitNotice(error)) throw error;
  }
  if (parsed) {
    const { text, ...content } = parsed;
    return { ...content, plaintext: text };
  }
  return {
    plaintext: null,
    html: null,
    attachments: [],
    truncated: false,
    sourceText: clipMailText(plaintext, MAX_MAIL_DISPLAY_CHARACTERS),
    sourceTruncated: plaintext.length > MAX_MAIL_DISPLAY_CHARACTERS,
    rawMimeFallback: true,
  };
}

async function handleDecryptMessage(payload: ({ armoredMessage: string } | { rawMime: string }) & {
  senderEmail?: string;
  senderPublicKeyArmored?: string;
  /** Set only when the sender resolved as this account, which alone may verify with its earlier keys. */
  senderIsSelf?: boolean;
  expectedVaultFingerprint?: string;
  editable?: boolean;
}) {
  const activePrivateKey = getActiveMailPrivateKey();
  const decryptionKeys = getActiveMailDecryptionKeys();
  if (!activePrivateKey) {
    throw new Error("Mail vault is not loaded on this device.");
  }

  if (
    payload.expectedVaultFingerprint &&
    activePrivateKey.getFingerprint().toUpperCase() !==
      payload.expectedVaultFingerprint.toUpperCase()
  ) {
    throw new Error("Mail encryption session changed.");
  }
  const verificationKeys = mailVerificationKeys(
    payload.senderPublicKeyArmored
      ? await readSenderPublicKeys(
          payload.senderPublicKeyArmored,
          openpgp.readKey,
        )
      : undefined,
    decryptionKeys,
    payload.senderIsSelf === true,
  );

  const decrypt = (source: string, keys: typeof verificationKeys) =>
    decryptMailLayers<openpgp.PrivateKey, openpgp.Key, openpgp.Message<string>>(
      {
        armoredMessage: source,
        decryptionKeys,
        verificationKeys: keys,
        extractMimeCiphertext: extractNestedPgpMimeCiphertext,
        decodePlaintext: decodeMailPlaintext,
      },
      openpgp,
    );
  const result = "rawMime" in payload
    ? { plaintext: payload.rawMime, signatureVerificationState: "not_signed" as const }
    : await decrypt(payload.armoredMessage, verificationKeys);
  const signed = await resolveSignedMailContent<
    openpgp.Key,
    openpgp.Message<Uint8Array>,
    openpgp.Signature
  >(
    {
      ...result,
      recheckEncrypted: "rawMime" in payload ? undefined : (key) => decrypt(payload.armoredMessage, key),
      senderEmail: payload.senderEmail,
      senderPublicKeyArmored: payload.senderPublicKeyArmored,
      ownKeys: Array.isArray(verificationKeys) ? verificationKeys : undefined,
    },
    openpgp,
  );
  if (getActiveMailPrivateKey() !== activePrivateKey)
    throw new Error("Mail encryption session changed.");
  const { plaintext, ...verification } = { ...result, ...signed };
  return {
    ...verification,
    ...readDecryptedContent(plaintext, payload.editable === true),
  } satisfies MailDecryptResult;
}

async function handleDeriveVaultKey(payload: {
  password: string;
  kdfParams: MailVaultKdfParams;
}) {
  const keyB64 = await deriveVaultKeyB64(payload.password, payload.kdfParams);
  return { keyB64 };
}

async function handleInspectPublicKey(payload: {
  armoredKey: string;
  knownArmoredKey?: string;
  forEncryption: boolean;
  certifiedAddress?: string;
  savedSigner?: boolean;
}) {
  return inspectMailPublicKey(payload, openpgp);
}

async function handleReadKeyUse({ starts }: { starts: Uint8Array[] }) {
  const keys = getActiveMailDecryptionKeys();
  if (keys.length === 0) throw new Error("Open the mailbox first.");
  return Promise.all(starts.map((start) => readMailKeyUse(start, keys, openpgp)));
}

type MailCryptoWorkerRequest =
  | {
      requestId: number;
      type: "INSPECT_PUBLIC_KEY";
      payload: Parameters<typeof handleInspectPublicKey>[0];
    }
  | {
      requestId: number;
      type: "GENERATE_PGP_KEYPAIR";
      payload: Parameters<typeof handleGenerateKeyPair>[0];
    }
  | {
      requestId: number;
      type: "LOAD_ACTIVE_VAULT";
      payload: Parameters<typeof loadActiveMailVault>[0];
    }
  | {
      requestId: number;
      type: "DECRYPT_PGP_MESSAGE";
      payload: Parameters<typeof handleDecryptMessage>[0];
    }
  | {
      requestId: number;
      type: "ENCRYPT_FOR_RECIPIENTS";
      payload: Parameters<typeof encryptForRecipients>[0];
    }
  | {
      requestId: number;
      type: "SIGN_DETACHED";
      payload: Parameters<typeof signDetached>[0];
    }
  | { requestId: number; type: "READ_KEY_USE"; payload: { starts: Uint8Array[] } }
  | { requestId: number; type: "CLEAR_ACTIVE_VAULT" }
  | {
      requestId: number;
      type: "DERIVE_VAULT_KEY";
      payload: Parameters<typeof handleDeriveVaultKey>[0];
    };

self.onmessage = async (event: MessageEvent<MailCryptoWorkerRequest>) => {
  const request = event.data;
  const commandType = request.type;

  try {
    let result: unknown;
    let transfer: ArrayBuffer[] = [];

    switch (request.type) {
      case "INSPECT_PUBLIC_KEY":
        result = await handleInspectPublicKey(request.payload);
        break;
      case "GENERATE_PGP_KEYPAIR":
        result = await handleGenerateKeyPair(request.payload);
        break;
      case "LOAD_ACTIVE_VAULT":
        result = await loadActiveMailVault(request.payload);
        break;
      case "DECRYPT_PGP_MESSAGE": {
        const decrypted = await handleDecryptMessage(request.payload);
        result = decrypted;
        transfer = decrypted.attachments.map(
          (attachment) => attachment.content.buffer,
        );
        break;
      }
      case "ENCRYPT_FOR_RECIPIENTS":
        result = await encryptForRecipients(request.payload);
        break;
      case "SIGN_DETACHED":
        result = await signDetached(request.payload);
        break;
      case "READ_KEY_USE":
        result = await handleReadKeyUse(request.payload);
        break;
      case "CLEAR_ACTIVE_VAULT":
        result = clearActiveMailVault();
        break;
      case "DERIVE_VAULT_KEY":
        result = await handleDeriveVaultKey(request.payload);
        break;
      default:
        throw new Error(`Unknown mail crypto worker command: ${commandType}`);
    }

    self.postMessage(
      {
        requestId: request.requestId,
        type: `${request.type}_RESULT`,
        payload: result,
      },
      { transfer },
    );
  } catch (error) {
    self.postMessage({
      requestId: request.requestId,
      error: error instanceof Error ? error.message : "Unknown worker error",
    });
  }
};

export {};
