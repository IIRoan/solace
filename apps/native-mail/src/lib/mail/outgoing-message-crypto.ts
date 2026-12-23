import {
  fingerprintMailContent,
  sealOutgoingMessageBody,
  MAIL_KEY_CONTINUITY_ENABLED,
  type MailSealer,
  type OutgoingMailContent,
  type OutgoingMessageBody,
  type OutgoingMimeAttachment,
} from "@workspace/calendar-core";
import { mailApiService } from "@workspace/native-core/lib/api";
import {
  encryptForRecipients,
  ensureVaultLoaded,
  isMailVaultCurrent,
  signDetached,
} from "./mail-crypto";
import type { MailRuntime } from "./mail-runtime";

/** Seals mail with the vault unlocked on this device. */
export async function createMailSealer(runtime: MailRuntime): Promise<MailSealer> {
  const context = await ensureVaultLoaded();
  const assertCurrent = () => {
    if (!isMailVaultCurrent(context)) throw new Error("Mail encryption session changed.");
  };
  assertCurrent();
  const sealer: MailSealer = {
    selfPublicKeyArmored: context.vault.publicKeyArmored,
    isCurrent: () => isMailVaultCurrent(context),
    encrypt: async (input) => {
      assertCurrent();
      const result = await encryptForRecipients(input);
      assertCurrent();
      return result;
    },
    sign: async (input) => {
      assertCurrent();
      const result = await signDetached(input);
      assertCurrent();
      return result;
    },
    upload: async (armoredMessage) => {
      assertCurrent();
      const { blobId, size } = await runtime.client.uploadBlob(
        runtime.session,
        new TextEncoder().encode(armoredMessage),
        "text/plain",
      );
      assertCurrent();
      return { blobId, size };
    },
  };
  return sealer;
}

type OutgoingContent = { plaintext: string; html?: string; mimeAttachments?: OutgoingMimeAttachment[] };

/** What looks an earlier submission up: only its fingerprint, so nothing is sealed or uploaded a second time. */
export async function describeSubmittedMessage(runtime: MailRuntime, content: OutgoingContent, encrypted: boolean) {
  const { isCurrent } = await createMailSealer(runtime);
  return {
    kind: "submitted" as const,
    textBody: "",
    encrypted,
    isCurrent,
    contentFingerprint: await fingerprintMailContent(
      { text: content.plaintext, html: content.html, attachments: content.mimeAttachments },
      isCurrent,
    ),
    pgpMimeCiphertext: undefined,
    pgpMimeMessage: undefined,
    signedMimeMessage: undefined,
    sentCopyCiphertext: null,
  };
}

export async function resolveOutgoingMessageBody(input: OutgoingContent & {
  runtime: MailRuntime;
  recipients: string[];
  /** What the self-sealed Sent copy stores when it differs from the submitted message. */
  sentCopyContent?: OutgoingMailContent;
  sign?: boolean;
  onRecipientsReady?: () => void;
}): Promise<OutgoingMessageBody> {
  const sealer = await createMailSealer(input.runtime);
  return sealOutgoingMessageBody({
    sign: input.sign,
    onRecipientsReady: input.onRecipientsReady,
    recipients: input.recipients,
    senderEmail: input.runtime.identities[0]?.email ?? "",
    internalDomain: input.runtime.config.defaultDomain,
    content: {
      text: input.plaintext,
      html: input.html,
      attachments: input.mimeAttachments,
    },
    sentCopyContent: input.sentCopyContent,
    sealer,
    getRecipientPublicKey: async (email) => {
      if (!MAIL_KEY_CONTINUITY_ENABLED) return (await mailApiService.getRecipientKey(email)).publicKeyArmored;
      const { resolveTrustedMailRecipient } = await import("./mail-trust");
      return resolveTrustedMailRecipient(input.runtime, email, sealer.isCurrent);
    },
    hasSavedRecipientKey: async (recipients) => {
      const { hasSavedMailKey } = await import("./mail-trust");
      return hasSavedMailKey(recipients);
    },
  });
}
