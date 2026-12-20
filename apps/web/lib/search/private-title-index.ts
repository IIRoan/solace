import { capturePrivateSearchRequest } from "./private-index-lifecycle";
import {
  type TitleIndexDocument,
  type TitleIndexShardPayload,
  buildMailBodyExcerpt,
  collectOwnMailAddresses,
  collectPrivateMailTitles,
  parsePrivateSearchCoverage,
  unknownPrivateSearchCoverage,
  withPrivateSearchBodyCoverage,
  type PrivateSearchCoverage,
  decryptSearchShard,
  encryptSearchShard,
  calendarTitleDocuments,
  refreshMailBodyExcerpts,
  runTasksWithConcurrencyLimit,
} from "@workspace/calendar-core";
import type { QueryClient } from "@tanstack/react-query";
import { calendarCorpusQueryOptions } from "./calendar-corpus";
import { mailDemoApiService } from "@/lib/mail/api-service";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";
import { getEncryptionSession } from "@/lib/e2ee-payloads";
import { getActiveE2eeSession } from "@/lib/e2ee-session";
import {
  openMailVaultBackup,
  previousPrivateKeysArmored,
} from "@/lib/mail/mail-vault-session";
import { getStoredMailVault } from "@/lib/mail/vault-storage";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";
import {
  classifyMessageEncryption,
  extractMessageBodies,
} from "@/lib/mail/message-security";
import { getUnlockedMailClient } from "@/lib/mail/mail-open-prefetch";
import type {
  JmapEmailMessage,
  JmapMailbox,
  JmapSession,
} from "@/lib/mail/types";
import {
  BrowserSearchIndexStore,
  TITLE_INDEX_SHARD_ID,
  titleIndexAdditionalData,
} from "./local-index-store";

const store = new BrowserSearchIndexStore();

export type PrivateTitleIndexSnapshot = {
  documents: TitleIndexDocument[];
  indexedAt: string | null;
  itemCount: number;
  /** Mail whose body excerpt is not indexed yet. */
  pendingBodies: number;
  loadedBodies: number;
  coverage: PrivateSearchCoverage;
};

const EMPTY_SNAPSHOT: PrivateTitleIndexSnapshot = {
  documents: [],
  indexedAt: null,
  itemCount: 0,
  pendingBodies: 0,
  loadedBodies: 0,
  coverage: unknownPrivateSearchCoverage(),
};

function sortMailboxes(mailboxes: JmapMailbox[]): JmapMailbox[] {
  const priority: Record<string, number> = {
    inbox: 0,
    archive: 1,
    sent: 2,
    drafts: 3,
    junk: 4,
    trash: 5,
  };
  return mailboxes.slice().sort((left, right) => {
    const leftPriority = priority[left.role?.toLowerCase() ?? ""] ?? 10;
    const rightPriority = priority[right.role?.toLowerCase() ?? ""] ?? 10;
    if (leftPriority !== rightPriority) return leftPriority - rightPriority;
    return left.name.localeCompare(right.name);
  });
}

async function loadCalendarTitleDocuments(
  queryClient: QueryClient,
  accountId: string,
): Promise<TitleIndexDocument[]> {
  const events = await queryClient.fetchQuery(calendarCorpusQueryOptions(accountId));
  return calendarTitleDocuments(events);
}

async function loadMailTitleDocuments(
  client: StalwartJmapClient,
  session: JmapSession,
  isCurrent: () => boolean,
) {
  const mailboxes = sortMailboxes(await client.getMailboxes(session));
  return collectPrivateMailTitles({
    mailboxIds: mailboxes.map((mailbox) => mailbox.id),
    isCurrent,
    loadPage: (mailboxId, position, limit) =>
      client.getMailboxMessages(session, mailboxId, { limit, position, calculateTotal: true }),
  });
}

async function messageBodyExcerpt(
  client: StalwartJmapClient,
  session: JmapSession,
  message: JmapEmailMessage,
  ensureVault: () => Promise<void>,
): Promise<string> {
  if (classifyMessageEncryption(message) === "plain") {
    return buildMailBodyExcerpt(extractMessageBodies(message));
  }
  await ensureVault();
  const decrypted = await decryptMessageForCompose({
    client,
    session,
    message,
    config: null,
  });
  return buildMailBodyExcerpt(decrypted);
}

async function loadMailVault(accountId: string, client: StalwartJmapClient, session: JmapSession): Promise<void> {
  const encryptionSession = await getEncryptionSession();
  if (encryptionSession?.userId !== accountId) {
    throw new Error("Account encryption key is unavailable.");
  }
  const alreadyLoaded = () => mailCryptoWorkerClient.getVerificationContext()?.ownerUserId === accountId;
  if (alreadyLoaded()) return;
  const remoteBackup = await mailDemoApiService
    .getAccountVaultBackup()
    .catch(() => null);
  const backup =
    remoteBackup ??
    (await getStoredMailVault(
      (await mailDemoApiService.getAccountStatus()).email,
    ));
  if (!backup?.wrappedSecret) throw new Error("Mail vault is unavailable.");
  const { vault, passphrase } = await openMailVaultBackup(backup, accountId);
  if (getActiveE2eeSession() !== encryptionSession) {
    throw new Error("Account encryption session changed.");
  }
  const identities = await client.getIdentities(session);
  if (getActiveE2eeSession() !== encryptionSession) throw new Error("Account encryption session changed.");
  if (alreadyLoaded()) return;
  await mailCryptoWorkerClient.loadVault({
    ownerUserId: accountId,
    ownAddresses: collectOwnMailAddresses([vault.email, session.username, ...identities.map((identity) => identity.email)]),
    privateKeyArmored: vault.encryptedPrivateKeyArmored,
    privateKeyPassphrase: passphrase,
    publicKeyArmored: vault.publicKeyArmored,
    previousPrivateKeysArmored: previousPrivateKeysArmored(vault),
  });
}

/** Decrypts one message at a time so indexing never holds several bodies in memory. */
function createBodyLoader(
  client: StalwartJmapClient,
  session: JmapSession,
  accountId: string,
) {
  let vaultReady: Promise<void> | undefined;
  const ensureVault = () => (vaultReady ??= loadMailVault(accountId, client, session));
  return async (batch: TitleIndexDocument[]): Promise<Map<string, string>> => {
    const ids = batch.flatMap((document) =>
      document.messageId ? [document.messageId] : [],
    );
    const messages = await client.getMessagesByIds(session, ids);
    const excerpts = new Map<string, string>();
    await runTasksWithConcurrencyLimit(
      messages.map((message) => async () => {
        try {
          excerpts.set(
            `mail:${message.id}`,
            await messageBodyExcerpt(client, session, message, ensureVault),
          );
        } catch {
          // Left out so the pass can tell unreadable messages from a locked vault.
        }
      }),
      1,
    );
    return excerpts;
  };
}

export async function loadPrivateTitleIndex(
  accountId: string,
): Promise<PrivateTitleIndexSnapshot> {
  try {
    const owner = capturePrivateSearchRequest(accountId);
    const key = await store.readKey();
    if (!key) return EMPTY_SNAPSHOT;
    const record = await store.get(TITLE_INDEX_SHARD_ID);
    if (!record) return EMPTY_SNAPSHOT;

    const cached = owner.session && owner.snapshots.get(owner.session);
    if (owner.isCurrent() && cached &&
        cached.shard.version === record.shard.version &&
        cached.shard.algorithm === record.shard.algorithm &&
        cached.shard.iv === record.shard.iv &&
        cached.shard.ciphertext === record.shard.ciphertext) {
      return cached.snapshot;
    }
    const payload = await decryptSearchShard<TitleIndexShardPayload>(
      key,
      record.shard,
      { additionalData: titleIndexAdditionalData(accountId) },
    );

    const coverage = parsePrivateSearchCoverage(payload.coverage);
    const snapshot = {
      documents: payload.documents,
      indexedAt: payload.indexedAt,
      itemCount: payload.documents.length,
      pendingBodies: coverage.bodies.pendingMessages ?? 0,
      loadedBodies: 0,
      coverage,
    };
    if (owner.session && owner.isCurrent()) owner.snapshots.set(owner.session, {
      shard: record.shard, snapshot,
    });
    return snapshot;
  } catch {
    return EMPTY_SNAPSHOT;
  }
}

export async function rebuildPrivateTitleIndex(input: {
  accountId: string;
  isCurrent?: () => boolean;
  queryClient: QueryClient;
  bodiesOnly?: boolean;
}): Promise<PrivateTitleIndexSnapshot> {
  const owner = capturePrivateSearchRequest(input.accountId);
  const request = { ...owner, isCurrent: () => owner.isCurrent() && (input.isCurrent?.() ?? true) };
  if (!request.isCurrent()) throw new Error("Private search was cancelled.");
  const previous = await loadPrivateTitleIndex(input.accountId);
  const cached = owner.session && owner.snapshots.get(owner.session);
  const backfill = input.bodiesOnly && cached?.snapshot === previous ? cached : null;
  const [calendarDocuments, mailClient] = await Promise.all([
    backfill ? previous.documents.filter((doc) => doc.source !== "mail") : loadCalendarTitleDocuments(input.queryClient, input.accountId),
    getUnlockedMailClient(input.accountId).catch(() => null),
  ]);

  if (backfill && !mailClient) return previous;
  const mailTitles = backfill
    ? { documents: previous.documents.filter((doc) => doc.source === "mail"), coverage: previous.coverage }
    : mailClient
    ? await loadMailTitleDocuments(mailClient.client, mailClient.session, request.isCurrent)
    : { documents: [], coverage: unknownPrivateSearchCoverage() };
  const {
    documents: mailDocuments,
    pending: pendingBodies,
    loaded: loadedBodies,
  } = mailClient
    ? await refreshMailBodyExcerpts({
        documents: mailTitles.documents,
        previous: previous.documents,
        loadBodies: createBodyLoader(
          mailClient.client,
          mailClient.session,
          input.accountId,
        ),
      })
    : { documents: mailTitles.documents, pending: 0, loaded: 0 };

  const documents = [...calendarDocuments, ...mailDocuments];
  const coverage = withPrivateSearchBodyCoverage(
    mailTitles.coverage,
    mailDocuments,
  );
  const payload: TitleIndexShardPayload = {
    documents,
    coverage,
    indexedAt: (backfill && previous.indexedAt) || new Date().toISOString(),
  };
  if (!request.isCurrent()) throw new Error("Private search was cancelled.");
  const key = await store.getOrCreateKey();
  const shard = await encryptSearchShard(key, payload, {
    additionalData: titleIndexAdditionalData(input.accountId),
    itemCount: documents.length,
  });

  if (!request.isCurrent()) throw new Error("Private search was cancelled.");
  await store.put({
    id: TITLE_INDEX_SHARD_ID,
    source: "title",
    accountId: input.accountId,
    shard,
  }, backfill?.shard.iv);

  const snapshot = {
    documents,
    indexedAt: payload.indexedAt,
    itemCount: documents.length,
    pendingBodies,
    loadedBodies,
    coverage,
  };
  if (owner.session && request.isCurrent()) {
    owner.snapshots.set(owner.session, { shard, snapshot: { ...snapshot, loadedBodies: 0 } });
  }
  return snapshot;
}

export function mailDocumentToMessageStub(
  document: TitleIndexDocument,
): JmapEmailMessage {
  return {
    id: document.messageId ?? document.id.replace(/^mail:/, ""),
    subject: document.title,
    threadId: document.threadId,
    receivedAt: document.timestamp,
    mailboxIds: Object.fromEntries(
      (document.mailboxIds ?? []).map((id) => [id, true] as const),
    ),
    from: document.from
      ? [{ name: document.from, email: document.from }]
      : undefined,
  };
}
