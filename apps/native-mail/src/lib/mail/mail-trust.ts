import * as openpgp from "openpgp";
import {
  createE2eeModule,
  getLegacyAccountKeys,
  parseEncryptedJsonPayload,
} from "@workspace/e2ee";
import {
  MailTrustApiService,
  MailTrustClient,
  createMailTrustAnchor,
  resealMailTrustHistory,
  resolveMailTrustRecipient,
  reviewMailTrustSender,
} from "@workspace/calendar-client";
import {
  collectOwnMailAddresses,
  createMailTrustReviewBridge,
  inspectMailPublicKey,
  MAIL_KEY_CONTINUITY_ENABLED,
  MailTrustBlockedError,
  normalizeMailTrustAddress,
  resolveMailSenderKeySource,
} from "@workspace/calendar-core";
import { httpClient, mailApiService } from "@workspace/native-core/lib/api";
import { getActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import { createNativeCryptoProvider } from "@workspace/native-core/lib/native-crypto-provider";
import {
  captureSessionDataScope,
  isSessionDataScopeCurrent,
  subscribeSessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { queryClient } from "@workspace/native-core/providers/QueryProvider";
import { ensureVaultLoaded, isMailVaultCurrent } from "./mail-crypto";
import {
  readMailTrustAnchor,
  writeMailTrustAnchor,
} from "./mail-trust-anchor-storage";
import type { MailRuntime } from "./mail-runtime";

export const mailTrustReviewBridge = createMailTrustReviewBridge();
let active: {
  session: NonNullable<ReturnType<typeof getActiveE2eeSession>>;
  vault: Awaited<ReturnType<typeof ensureVaultLoaded>>;
  client: MailTrustClient;
} | null = null;
if (MAIL_KEY_CONTINUITY_ENABLED)
  subscribeSessionDataScope(() => {
    active = null;
    mailTrustReviewBridge.cancel();
  });

async function clientFor(): Promise<MailTrustClient> {
  const scope = captureSessionDataScope();
  if (!scope || !isSessionDataScopeCurrent(scope))
    throw new MailTrustBlockedError({ kind: "unavailable" });
  const vault = await ensureVaultLoaded();
  const session = getActiveE2eeSession();
  if (
    !session ||
    !isSessionDataScopeCurrent(scope) ||
    session.userId !== scope.accountId ||
    vault.vault.userId !== session.userId
  )
    throw new Error("Mail encryption session changed.");
  if (active?.session === session && isMailVaultCurrent(active.vault))
    return active.client;
  const isCurrent = () =>
    getActiveE2eeSession() === session &&
    isSessionDataScopeCurrent(scope) &&
    isMailVaultCurrent(vault);
  if (!isCurrent()) throw new Error("Mail encryption session changed.");
  const api = new MailTrustApiService(httpClient, isCurrent);
  const provider = createNativeCryptoProvider();
  if (!provider) throw new MailTrustBlockedError({ kind: "unavailable" });
  const crypto = createE2eeModule(provider);
  const cipher = {
    encryptJson: async (value: unknown, aad: string) =>
      JSON.stringify(
        await crypto.encryptJsonPayload(session.accountKey, value, aad),
      ),
    decryptJson: async (encrypted: string, aad: string) => {
      const payload = parseEncryptedJsonPayload(encrypted);
      return payload
        ? crypto
            .decryptJsonPayload<unknown>(session.accountKey, payload, aad)
            .catch(() => null)
        : null;
    },
  };
  const anchor = createMailTrustAnchor({
    accountId: session.userId,
    ...cipher,
    readCiphertext: () => readMailTrustAnchor(session.userId),
    writeCiphertext: (value, expected) =>
      writeMailTrustAnchor(session.userId, value, expected),
  });
  const client = new MailTrustClient({
    accountId: session.userId,
    isCurrent,
    ...cipher,
    ...api.forAccount(session.userId, queryClient),
    readAnchor: anchor.read,
    markEstablished: anchor.mark,
    inspectKey: (armoredKey, knownArmoredKey, purpose, certifiedAddress) =>
      inspectMailPublicKey(
        {
          armoredKey,
          knownArmoredKey,
          forEncryption: purpose === "send",
          ...(purpose === "saved_signer" ? { savedSigner: true } : {}),
          certifiedAddress,
        },
        openpgp,
      ),
  });
  active = { session, vault, client };
  return client;
}

/** Whether this account ever replaced its account key, so an earlier one may still be needed. */
export function holdsRetiredAccountKey(): boolean {
  const session = getActiveE2eeSession();
  return session !== null && getLegacyAccountKeys(session.accountKey).length > 0;
}

/** Runs once behind an opened mailbox; saved keys that cannot move now are tried again at the next start. */
export async function resealSavedMailKeys(): Promise<void> {
  if (!MAIL_KEY_CONTINUITY_ENABLED || !holdsRetiredAccountKey()) return;
  await resealMailTrustHistory(httpClient, await clientFor());
}

export async function resolveTrustedMailRecipient(
  runtime: MailRuntime,
  emailInput: string,
  isCurrent: () => boolean,
): Promise<string> {
  const email = normalizeMailTrustAddress(emailInput);
  if (!isCurrent()) throw new Error("Mail encryption session changed.");
  const vault = await ensureVaultLoaded();
  if (!isCurrent()) throw new Error("Mail encryption session changed.");
  if (
    resolveMailSenderKeySource({
      senderEmail: email,
      ownAddresses: collectOwnMailAddresses([
        vault.vault.email,
        runtime.session.username,
        ...runtime.identities.map((identity) => identity.email),
      ]),
      internalDomain: null,
    }) === "self"
  )
    return vault.vault.publicKeyArmored;
  const lookup = async () => (await mailApiService.getRecipientKey(email)).publicKeyArmored;
  if (!MAIL_KEY_CONTINUITY_ENABLED) return lookup();
  return resolveMailTrustRecipient({
    client: await clientFor(),
    email,
    lookup,
    review: mailTrustReviewBridge.request,
    isCurrent,
  });
}

/** Whether this device saved a key for any of these recipients, which then never get unencrypted mail. */
export async function hasSavedMailKey(
  emails: string[],
): Promise<boolean> {
  return (await clientFor()).hasSavedKey(emails);
}

export async function hasExternalMailSigner(email: string) {
  return (await clientFor()).hasExternalSigner(email);
}

export async function inspectExternalMailSender(email: string) {
  return (await clientFor()).verifyExternalSender(email, mailTrustReviewBridge.request);
}

export async function inspectPinnedMailSender(
  email: string,
  lookup: () => Promise<string> = async () =>
    (await mailApiService.getRecipientKey(email)).publicKeyArmored,
) {
  return (await clientFor()).verifySender(email, lookup);
}

export async function reviewMailSenderKey(
  email: string,
): Promise<void> {
  if (!MAIL_KEY_CONTINUITY_ENABLED) return;
  const scope = captureSessionDataScope();
  const client = await clientFor();
  return reviewMailTrustSender({
    client,
    email,
    lookup: async () => (await mailApiService.getRecipientKey(email)).publicKeyArmored,
    review: mailTrustReviewBridge.request,
    isCurrent: () => isSessionDataScopeCurrent(scope),
  });
}
