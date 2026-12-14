import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  normalizeEmailAddress,
  MAIL_KEY_CONTINUITY_ENABLED,
  MailTrustBlockedError,
  type MailSenderVerification,
  resolveMailSenderKeySource,
  mailSignerAddress,
  resolveMailSignerReview,
  mailSignatureBlobId,
  collectOwnMailAddresses,
} from "@workspace/calendar-core";
import { mailApiService } from "@workspace/native-core/lib/api";
import {
  decryptMailMessage,
  decryptPgpMimeMessage,
  readSignedMessage,
  ensureVaultLoaded,
  type MailDecryptResult,
} from "./mail-crypto";
import {
  classifyMessageEncryption,
  resolveInlinePgpArmoredCiphertext,
} from "./message-security";
import type { MailRuntime } from "./mail-runtime";
import type { JmapEmailMessage } from "./types";

const directoryKeyLookups = new Map<string, Promise<string | undefined>>();

export function clearSenderKeyCache(): void {
  directoryKeyLookups.clear();
}

/** One directory lookup per sender; failures are forgotten so the next message retries. */
function lookupDirectoryKey(email: string): Promise<string | undefined> {
  let lookup = directoryKeyLookups.get(email);
  if (!lookup) {
    lookup = mailApiService.getRecipientKey(email).then(
      (key) => key.publicKeyArmored,
      () => {
        directoryKeyLookups.delete(email);
        return undefined;
      },
    );
    directoryKeyLookups.set(email, lookup);
  }
  return lookup;
}

export async function hasSavedExternalSigner(runtime: MailRuntime, email: string): Promise<boolean> {
  const scope = captureSessionDataScope();
  const trust = await import("./mail-trust");
  if (!isSessionDataScopeCurrent(scope)) return false;
  const saved = await trust.hasExternalMailSigner(email, runtime);
  return isSessionDataScopeCurrent(scope) && saved;
}

/** Best-effort sender key so decrypt can verify signatures, not only unwrap. */
export async function resolveSenderVerification(
  runtime: MailRuntime,
  senderEmail: string | undefined,
): Promise<MailSenderVerification> {
  const email = senderEmail ? normalizeEmailAddress(senderEmail) : "";
  if (!email) {
    return { senderKeyTrustState: { kind: "not_applicable" } };
  }

  const source = resolveMailSenderKeySource({
    senderEmail: email,
    ownAddresses: collectOwnMailAddresses([
      runtime.session.username,
      ...runtime.identities.map((identity) => identity.email),
    ]),
    internalDomain: runtime.config.defaultDomain,
  });

  if (source === "self") {
    try {
      const unlocked = await ensureVaultLoaded(runtime);
      return {
        senderPublicKeyArmored: unlocked.vault.publicKeyArmored,
        senderKeyTrustState: { kind: "self" },
      };
    } catch {
      return {
        senderKeyTrustState: { kind: "unavailable", reason: "history" },
      };
    }
  }

  if (source === "none")
    return { senderKeyTrustState: { kind: "not_applicable" } };

  if (source === "external" || MAIL_KEY_CONTINUITY_ENABLED) {
    const scope = captureSessionDataScope();
    const trust = await import("./mail-trust");
    if (!isSessionDataScopeCurrent(scope))
      throw new Error("Mail encryption session changed.");
    const inspection = source === "external"
      ? trust.inspectExternalMailSender(email, runtime)
      : trust.inspectPinnedMailSender(runtime, email, async () => {
          const key = await lookupDirectoryKey(email);
          if (!key) throw new Error("Sender key is unavailable.");
          return key;
        });
    const result = await inspection.catch((error: unknown): MailSenderVerification => {
      if (source === "directory" && !(error instanceof MailTrustBlockedError)) throw error;
      return { senderKeyTrustState: { kind: "unavailable", reason: "history" } };
    });
    if (!isSessionDataScopeCurrent(scope))
      throw new Error("Mail encryption session changed.");
    return result;
  }
  return { senderPublicKeyArmored: await lookupDirectoryKey(email) };
}

export async function resolveSenderVerificationKey(
  runtime: MailRuntime,
  senderEmail: string | undefined,
): Promise<string | undefined> {
  return (await resolveSenderVerification(runtime, senderEmail))
    .senderPublicKeyArmored;
}

/** Decrypt an encrypted JMAP message and verify the sender signature when possible. */
export async function decryptEncryptedMessage(
  runtime: MailRuntime,
  message: JmapEmailMessage,
): Promise<MailDecryptResult> {
  const scope = captureSessionDataScope();
  const assertCurrent = () => {
    if (!isSessionDataScopeCurrent(scope))
      throw new Error("Mail encryption session changed.");
  };
  assertCurrent();
  const senderEmail = mailSignerAddress(message.from);
  const verification = await resolveSenderVerification(runtime, senderEmail);
  assertCurrent();
  const senderPublicKeyArmored = verification.senderPublicKeyArmored;
  const senderIsSelf = verification.senderKeyTrustState?.kind === "self";
  const encryption = classifyMessageEncryption(message);
  const finish = (result: MailDecryptResult): MailDecryptResult => {
    assertCurrent();
    const { attachedSenderKey, replacementSenderKey, ...body } = result;
    const unreadable = result.rawMimeFallback && !result.html;
    return {
      ...body,
      ...resolveMailSignerReview(
        verification,
        unreadable ? undefined : attachedSenderKey,
        unreadable ? undefined : replacementSenderKey,
      ),
    };
  };

  if (encryption === "inline_pgp") {
    const armoredMessage = await resolveInlinePgpArmoredCiphertext({
      message,
      fetchBlob: (blobId) =>
        runtime.client.getBlobAsText(runtime.session, blobId),
    });
    assertCurrent();
    const result = await decryptMailMessage(
      runtime,
      message.id,
      armoredMessage,
      senderPublicKeyArmored,
      undefined,
      senderEmail,
      senderIsSelf,
    );
    return finish(result);
  }

  if (encryption === "pgp_mime") {
    const result = await decryptPgpMimeMessage(
      runtime,
      message.id,
      message.bodyStructure,
      senderPublicKeyArmored,
      undefined,
      senderEmail,
      senderIsSelf,
    );
    return finish(result);
  }

  const blobId = mailSignatureBlobId(message);
  if (blobId) {
    const rawMime = await runtime.client.getBlobAsText(runtime.session, blobId);
    assertCurrent();
    return finish(await readSignedMessage(runtime, rawMime, senderEmail, senderPublicKeyArmored, senderIsSelf));
  }

  throw new Error(`Unsupported encryption type: ${encryption}`);
}
