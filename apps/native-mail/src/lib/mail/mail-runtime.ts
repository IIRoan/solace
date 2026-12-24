import {
  capIdentitiesForPicker,
  resolveMailServerPolicy,
  isMailAccountEncryptedAtRest,
  type MailServerPolicy,
} from "@workspace/calendar-core";
import {
  StalwartJmapClient,
  getPrimaryMailAccountId,
} from "./jmap-client";
import { mailApiService } from "@workspace/native-core/lib/api";
import { createServerMailTokenManager, mailFetch } from "./mail-api";
import { waitForVaultUnlock } from "./vault-unlock-gate";
import { sortMailboxes } from "./mail-helpers";
import type { JmapIdentity, JmapMailbox, MailDemoConfig } from "./types";

export type MailRuntime = {
  config: MailDemoConfig;
  client: StalwartJmapClient;
  session: import("./types").JmapSession;
  accountId: string;
  mailboxes: JmapMailbox[];
  identities: JmapIdentity[];
  pickerIdentities: JmapIdentity[];
  /** Server-side encryption-at-rest (not E2EE); bodies still arrive readable. */
  encryptedAtRest: boolean;
  mailServerPolicy: MailServerPolicy;
};

export async function refreshMailRuntimePolicy(
  runtime: MailRuntime,
): Promise<MailRuntime> {
  const [updatedPolicy, accountSettings] = await Promise.all([
    runtime.client.syncMailServerPolicy(runtime.session, {
      force: true,
    }),
    runtime.client.getAccountSettings(runtime.session),
  ]);
  const mailServerPolicy = updatedPolicy ?? runtime.mailServerPolicy;

  return {
    ...runtime,
    encryptedAtRest: isMailAccountEncryptedAtRest(accountSettings),
    pickerIdentities: capIdentitiesForPicker(
      runtime.identities,
      mailServerPolicy,
    ),
    mailServerPolicy,
  };
}

/** Serializable part of a runtime; the JMAP client is rebuilt from `config` on restore. */
export type PersistedMailRuntime = Omit<MailRuntime, "client" | "pickerIdentities">;

function createMailClient(config: MailRuntime["config"], unlocked?: Promise<void>): StalwartJmapClient {
  const createTokenManager = () => createServerMailTokenManager(config.oauth.mailTokenEndpoint);
  let tokenManager = createTokenManager();
  // The server refuses a token asked for before the unlock, so nothing after it may wait for that same request.
  unlocked?.then(() => { tokenManager = createTokenManager(); }).catch(() => undefined);
  return new StalwartJmapClient({
    baseUrl: config.discoveryBaseUrl,
    getAccessToken: () => tokenManager.getAccessToken(),
    fetcher: mailFetch,
  });
}

export function toPersistedMailRuntime(
  runtime: MailRuntime,
): PersistedMailRuntime {
  return {
    config: runtime.config,
    session: runtime.session,
    accountId: runtime.accountId,
    mailboxes: runtime.mailboxes,
    identities: runtime.identities,
    encryptedAtRest: runtime.encryptedAtRest,
    mailServerPolicy: runtime.mailServerPolicy,
  };
}

/** Rebuilds a usable runtime from a saved snapshot without any network round trip; tokens are fetched lazily on first call. */
export function restoreMailRuntime(persisted: PersistedMailRuntime): MailRuntime {
  const client = createMailClient(persisted.config, waitForVaultUnlock());
  client.setMailServerPolicy(
    persisted.mailServerPolicy,
    persisted.config.serverLimits ?? null,
  );
  return {
    ...persisted,
    // A cached boolean cannot attest to current server policy after an offline restore.
    encryptedAtRest: false,
    client,
    pickerIdentities: capIdentitiesForPicker(
      persisted.identities,
      persisted.mailServerPolicy,
    ),
  };
}

/** Builds an authenticated JMAP runtime for the signed-in user once mailbox provisioning completed. */
export async function buildMailRuntime(knownConfig?: MailDemoConfig): Promise<MailRuntime> {
  const config = knownConfig ?? await mailApiService.getConfig();
  const client = createMailClient(config);

  const session = await client.discoverSession();
  const accountId = getPrimaryMailAccountId(session);
  if (!accountId) {
    throw new Error("JMAP session did not include a primary mail account.");
  }

  const [accountSettings, stalwartPolicy, mailboxes, identities] =
    await Promise.all([
      client.getAccountSettings(session).catch(() => ({}) as Record<
        string,
        unknown
      >),
      client.getStalwartPolicySingletons(session),
      client.getMailboxes(session),
      client.getIdentities(session).catch(() => [] as JmapIdentity[]),
    ]);

  await client.ensureEncryptOnAppendDisabled(session).catch(() => undefined);

  const encryptedAtRest = isMailAccountEncryptedAtRest(accountSettings);

  const mailServerPolicy = resolveMailServerPolicy({
    session,
    emailSettings: stalwartPolicy.emailSettings,
    jmapSettings: stalwartPolicy.jmapSettings,
    configPolicy: config.serverLimits ?? null,
  });
  client.setMailServerPolicy(mailServerPolicy, config.serverLimits ?? null);

  return {
    config,
    client,
    session,
    accountId,
    mailboxes: sortMailboxes(mailboxes),
    identities,
    pickerIdentities: capIdentitiesForPicker(identities, mailServerPolicy),
    encryptedAtRest,
    mailServerPolicy,
  };
}
