import { downloadJmapBlob } from "./jmap-download";
import { countMailKeyUse, type MailKeyUseCount } from "./mail-key-use";
import { sanitizeContext } from "@workspace/calendar-core/report-redaction";
import type { WorkspaceLogger } from "@workspace/logger";
import {
  assertMailSendCurrent,
  extractTextQueryFromJmapFilter,
  toJmapTextQuery,
  isCustomMailbox,
  isJmapServerUnavailable,
  reportReachability,
  confirmMailFiltersSet,
  assertSuccessfulJmapResponses,
  assertVacationResponseSet,
  buildBearerAuthHeader,
  buildEmailDestroyMethodCall,
  buildEmailKeywordMethodCall,
  buildEmailMoveMethodCall,
  buildEmailRestoreMailboxesMethodCall,
  buildMaskedAddressCreateCalls,
  buildMaskedAddressDestroyCall,
  buildMaskedAddressGetCall,
  buildMaskedAddressUpdateCall,
  buildMailFiltersGetCalls,
  buildUnreadMailboxQueryMethodCall,
  buildVacationResponseGetCall,
  buildVacationResponseSetCall,
  cancelHeldJmapSubmission,
  chunkArray,
  chunkJmapMethodCalls,
  confirmJmapSend,
  createMailboxNameMigration,
  DEFAULT_JMAP_MAX_METHOD_CALLS,
  drainMailboxInBatches,
  EMPTY_MAILBOX_BATCH_SIZE,
  encryptsOnAppend,
  findMaskedAddressId,
  getMailSendAttemptStore,
  getPrimaryMailAccountId,
  findJmapResponseError,
  getSubmissionAccountId,
  jmapMethodCallsHaveDependencies,
  listScheduledJmapSends,
  mailFoldersKey,
  MailServerError,
  MASKED_ADDRESS_DETAILS_AAD,
  MASKED_ADDRESS_LABELS,
  MASKED_ADDRESS_USING,
  MAIL_FILTERS_CHANGED_MEANWHILE,
  MAIL_FILTERS_OTHER_SCRIPT,
  MAIL_FILTERS_USING,
  MailFilterError,
  MaskedAddressError,
  moveCanceledJmapCopyToDrafts,
  onlyInMailFilterState,
  remainingMailFilterCalls,
  openMailboxNames,
  orderByIds,
  mergeMaskedAddressDraft,
  parseCreatedMaskedAddressId,
  parseMailFilterFolders,
  parseMailFilters,
  parseVacationResponseGet,
  readMaskedAddresses,
  resolveMailboxSearchPageSize,
  resolveMailServerPolicy,
  saveJmapDraft,
  sealMaskedAddressDetails,
  sendJmapMessage,
  sortMailMessagesBySearchRelevance,
  STALWART_EMAIL_POLICY_PROPERTIES,
  STALWART_JMAP_POLICY_PROPERTIES,
  vacationResponseAccountId,
  VACATION_RESPONSE_USING,
  withDraftsSeen,
  withListedMailFiles,
  withMailSendCommand,
  type HeldSubmissionCancelResult,
  type JmapDraft,
  type JmapEmailChanges,
  type JmapEmailMessage,
  type JmapEmailSetMethodCall,
  type JmapIdentity,
  type JmapMailbox,
  type JmapMethodCallLike,
  type JmapPgpMimeCiphertext,
  type JmapSession,
  type MailboxNameCipher,
  type MailMailboxRestore,
  type MailFilterChange,
  type MailFilters,
  type MailboxNameInventory,
  type MailStartUse,
  type MailServerPolicy,
  type MailSendAttempt,
  type MailSendRecord,
  type MailServerPolicyConfig,
  type MaskedAddress,
  type MaskedAddressDetails,
  type MaskedAddressDraft,
  type MaskedAddressExpiry,
  type ScheduledMailSend,
  type ScopedOutgoingJmapMessage,
  type SentJmapMessage,
  type VacationResponse,
  type VacationResponseUpdate,
} from "@workspace/calendar-core";

export type JmapEnvelope = { methodResponses?: JmapMethodCallLike[] };

export type JmapFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export type JmapMailClientInput = {
  baseUrl: string;
  accessToken?: string;
  getAccessToken?: (() => Promise<string> | string) | undefined;
  fetcher: JmapFetcher;
  subscribeSession: (cancel: () => void) => () => void;
  onUnauthorized?: () => void | Promise<void>;
  getMailboxNameCipher: () => Promise<MailboxNameCipher | null>;
};

type EmailView = {
  properties: readonly string[];
  bodies?: "text" | "all";
};

function emailGetArgs({ properties, bodies }: EmailView) {
  return {
    properties,
    ...(bodies && { fetchTextBodyValues: true, fetchHTMLBodyValues: true }),
    ...(bodies === "all" && { fetchAllBodyValues: true }),
  };
}

type MailboxQuery = {
  filter: Record<string, unknown>;
  limit: number;
  position?: number;
  anchor?: string;
  anchorOffset?: number;
  calculateTotal?: boolean;
};

/** A page of a folder; `hasMore` is the server's word that older mail follows it. */
type MailboxPage = { messages: JmapEmailMessage[]; total: number; hasMore: boolean };

const MAIL_SERVER_POLICY_REFRESH_TTL_MS = 60_000;
/** Any change to the mailbox makes an Undo or a delete read again, so a busy one gets a few tries. */
const MAX_UNMOVED_ATTEMPTS = 4;
const MAILBOX_IDS_PAGE_SIZE = 1000;
function reportStoreReachability(envelope: JmapEnvelope): JmapEnvelope {
  reportReachability("mail", !isJmapServerUnavailable(envelope.methodResponses));
  return envelope;
}

const MAIL_CAPABILITIES = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
];

const BLOB_CAPABILITIES = [...MAIL_CAPABILITIES, "urn:ietf:params:jmap:blob"];

export abstract class JmapMailClient {
  protected mailServerPolicy: MailServerPolicy | null = null;
  private mailServerPolicyConfig: Partial<MailServerPolicyConfig> | null = null;
  private mailServerPolicyFetchedAtMs = 0;
  private mailServerPolicyInflight: Promise<MailServerPolicy | null> | null =
    null;
  protected readonly baseUrl: string;
  protected readonly fetcher: JmapFetcher;
  private readonly subscribeSession: JmapMailClientInput["subscribeSession"];
  protected readonly onUnauthorized: JmapMailClientInput["onUnauthorized"];
  private readonly accessTokenProvider: () => Promise<string> | string;
  protected readonly getMailboxNameCipher: () => Promise<MailboxNameCipher | null>;

  protected constructor(
    input: JmapMailClientInput,
    private readonly log: WorkspaceLogger,
  ) {
    this.baseUrl = input.baseUrl;
    this.fetcher = input.fetcher;
    this.subscribeSession = input.subscribeSession;
    this.onUnauthorized = input.onUnauthorized;
    this.getMailboxNameCipher = input.getMailboxNameCipher;
    const { accessToken } = input;
    const accessTokenProvider =
      input.getAccessToken || (accessToken ? () => accessToken : undefined);
    if (!accessTokenProvider) {
      throw new Error("A mail access token is required for JMAP clients.");
    }
    this.accessTokenProvider = accessTokenProvider;
  }

  /** Sends one JMAP request and reads its envelope; the platform decides how failures surface. */
  protected abstract executeCall(
    session: JmapSession,
    capabilities: string[],
    methodCalls: JmapMethodCallLike[],
    isCurrent?: () => boolean,
  ): Promise<JmapEnvelope>;

  /** Uploads an outgoing message's wire form for Email/import. */
  protected abstract uploadMessageWire(
    session: JmapSession,
    wire: string,
    isCurrent: () => boolean,
  ): Promise<JmapPgpMimeCiphertext>;

  private readonly staleDrafts = new Map<string, string[]>();
  private readonly mailboxNameMigrations = new WeakMap<
    MailboxNameCipher,
    ReturnType<typeof createMailboxNameMigration>
  >();

  protected abstract callMailboxNameMigration(
    session: JmapSession,
    methodCalls: JmapMethodCallLike[],
    isCurrent: () => boolean,
  ): Promise<JmapEnvelope>;

  protected abstract readonly emailViews: Record<"row" | "index" | "search" | "detail", EmailView>;

  protected abstract getDefaultMailboxPageSize(): number;

  abstract discoverSession(): Promise<JmapSession>;

  /** One small read of the mail store, which answers `serverUnavailable` while it is down; `call` reports the outcome. */
  async probeReachability(): Promise<void> {
    const session = await this.discoverSession();
    const accountId = this.requirePrimaryAccountId(session);
    await this.call(session, MAIL_CAPABILITIES, [
      ["Mailbox/get", { accountId, ids: null, properties: ["id"] }, "reachability"],
    ]);
  }

  protected async getAuthorizationHeader(): Promise<string> {
    const accessToken = await this.accessTokenProvider();

    if (!accessToken) {
      throw new MailServerError("No mail access token is available.");
    }

    return buildBearerAuthHeader(accessToken);
  }

  protected async requestSessionResource(): Promise<Response> {
    const authorization = await this.getAuthorizationHeader();
    return this.fetcher(`${this.baseUrl}/.well-known/jmap`, {
      method: "GET",
      headers: {
        Authorization: authorization,
      },
      redirect: "follow",
    });
  }

  /** The session resource's JSON, or an error that says whether sign-in or the server failed. */
  protected async readSessionResource(response: Response): Promise<unknown> {
    if (!response.ok) {
      let detail = "";
      try {
        const body: unknown = await response.json();
        if (
          typeof body === "object" &&
          body !== null &&
          "message" in body &&
          typeof body.message === "string" &&
          body.message
        ) {
          detail = ` — ${body.message}`;
        }
      } catch {
        /* ignore parse failure */
      }
      if (response.status === 401)
        throw new Error(
          "Mail sign-in expired or was rejected by the mail server.",
        );
      if (response.status === 503)
        throw new MailServerError(`Mail server is unreachable${detail}.`);
      throw new MailServerError(
        `Could not connect to the mail server (${response.status})${detail}.`,
      );
    }

    return response.json();
  }

  protected async call(
    session: JmapSession,
    capabilities: string[],
    methodCalls: JmapMethodCallLike[],
    isCurrent?: () => boolean,
  ): Promise<JmapEnvelope> {
    const maxMethodCalls = this.getMaxMethodCalls();
    if (
      methodCalls.length <= maxMethodCalls ||
      jmapMethodCallsHaveDependencies(methodCalls)
    ) {
      return reportStoreReachability(
        await this.executeCall(session, capabilities, methodCalls, isCurrent),
      );
    }

    // Chunks only run when no call references another's result, so the requests are independent.
    const envelopes = await Promise.all(
      chunkJmapMethodCalls(methodCalls, maxMethodCalls).map((chunk) =>
        this.executeCall(session, capabilities, chunk, isCurrent),
      ),
    );
    return reportStoreReachability({
      methodResponses: envelopes.flatMap(
        (envelope) => envelope.methodResponses ?? [],
      ),
    });
  }

  protected async postJmapRequest(
    session: JmapSession,
    capabilities: string[],
    methodCalls: JmapMethodCallLike[],
    isCurrent?: () => boolean,
  ): Promise<Response> {
    assertMailSendCurrent({ isCurrent });
    const authorization = await this.getAuthorizationHeader();
    assertMailSendCurrent({ isCurrent });
    return this.fetcher(session.apiUrl, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        using: capabilities,
        methodCalls,
      }),
    });
  }

  protected blobUploadUrl(session: JmapSession): string {
    const accountId = this.requirePrimaryAccountId(session);
    if (!session.uploadUrl) {
      throw new MailServerError("No upload URL in JMAP session.");
    }
    return session.uploadUrl.replace(
      "{accountId}",
      encodeURIComponent(accountId),
    );
  }

  protected blobDownloadUrl(
    session: JmapSession,
    blobId: string,
    name: string,
    type: string,
  ): string {
    const accountId = this.requirePrimaryAccountId(session);
    if (!session.downloadUrl) {
      throw new MailServerError("No download URL in JMAP session.");
    }
    return session.downloadUrl
      .replace("{accountId}", encodeURIComponent(accountId))
      .replace("{blobId}", encodeURIComponent(blobId))
      .replace("{name}", encodeURIComponent(name))
      .replace("{type}", encodeURIComponent(type));
  }

  async getBlobAsText(session: JmapSession, blobId: string, signal?: AbortSignal): Promise<string> {
    const url = this.blobDownloadUrl(session, blobId, "encrypted.asc", "application/octet-stream");
    return new TextDecoder().decode(await this.downloadBytes(url, signal));
  }

  protected downloadBytes(url: string, signal?: AbortSignal) {
    let refreshed = false;
    return downloadJmapBlob(async (headers, active) => {
      const request = async () => {
        if (active.aborted) throw new Error("Mail download cancelled.");
        const authorization = await this.getAuthorizationHeader();
        if (active.aborted) throw new Error("Mail download cancelled.");
        return this.fetcher(url, {
          headers: { ...headers, Authorization: authorization },
          signal: active,
        });
      };
      const response = await request();
      if (response.status !== 401 || !this.onUnauthorized || refreshed || active.aborted) return response;
      refreshed = true;
      await response.body?.cancel();
      await this.onUnauthorized();
      return request();
    }, this.subscribeSession, signal);
  }

  /** Email/get in chunks of the server's result limit, fetched in parallel. */
  protected async getEmails<T>(
    session: JmapSession,
    ids: string[],
    args: Record<string, unknown>,
  ): Promise<{ list: T[]; notFound: string[] }> {
    if (ids.length === 0) {
      return { list: [], notFound: [] };
    }

    const accountId = this.requirePrimaryAccountId(session);
    const results = await Promise.all(
      chunkArray(ids, this.getEmailGetChunkSize()).map(async (chunk) => {
        const envelope = await this.call(session, MAIL_CAPABILITIES, [
          ["Email/get", { accountId, ids: chunk, ...args }, "c1"],
        ]);
        return this.getMethodResult<{ list?: T[]; notFound?: string[] }>(
          envelope,
          "Email/get",
        );
      }),
    );

    return {
      list: results.flatMap((result) => result.list ?? []),
      notFound: results.flatMap((result) => result.notFound ?? []),
    };
  }

  protected requirePrimaryAccountId(session: JmapSession): string {
    const accountId = getPrimaryMailAccountId(session);

    if (!accountId) {
      throw new MailServerError("JMAP session did not include a primary mail account.");
    }

    return accountId;
  }

  protected getMethodResult<T>(envelope: JmapEnvelope, methodName: string): T {
    const tuple = (envelope.methodResponses ?? []).find(
      (entry) => entry[0] === methodName,
    );

    if (!tuple) {
      throw new MailServerError(`JMAP response did not include ${methodName}.`);
    }

    const result = tuple[1];
    if (methodName === "Email/get" && Array.isArray(result.list)) {
      return {
        ...result,
        list: withDraftsSeen(result.list as JmapEmailMessage[]).map(withListedMailFiles),
      } as T;
    }
    return result as T;
  }

  setMailServerPolicy(
    policy: MailServerPolicy | null,
    configPolicy: Partial<MailServerPolicyConfig> | null = null,
  ): void {
    this.mailServerPolicy = policy;
    this.mailServerPolicyConfig = configPolicy;
    this.mailServerPolicyFetchedAtMs = policy ? Date.now() : 0;
  }

  async syncMailServerPolicy(
    session: JmapSession,
    options?: { force?: boolean },
  ): Promise<MailServerPolicy | null> {
    if (
      !options?.force &&
      this.mailServerPolicy &&
      Date.now() - this.mailServerPolicyFetchedAtMs <
        MAIL_SERVER_POLICY_REFRESH_TTL_MS
    ) {
      return this.mailServerPolicy;
    }

    if (this.mailServerPolicyInflight) {
      return this.mailServerPolicyInflight;
    }

    const inflight = this.getStalwartPolicySingletons(session)
      .then((stalwartPolicy) => {
        const nextPolicy = resolveMailServerPolicy({
          session,
          emailSettings: stalwartPolicy.emailSettings,
          jmapSettings: stalwartPolicy.jmapSettings,
          configPolicy: this.mailServerPolicyConfig,
        });
        this.setMailServerPolicy(nextPolicy, this.mailServerPolicyConfig);
        return nextPolicy;
      })
      .finally(() => {
        if (this.mailServerPolicyInflight === inflight) {
          this.mailServerPolicyInflight = null;
        }
      });

    this.mailServerPolicyInflight = inflight;
    return inflight;
  }

  protected getEmailGetChunkSize(): number {
    return this.mailServerPolicy?.getMaxResults ?? 500;
  }

  protected getDefaultSearchPageSize(): number {
    return this.mailServerPolicy
      ? resolveMailboxSearchPageSize(this.mailServerPolicy, 40)
      : 40;
  }

  protected getMaxMethodCalls(): number {
    return (
      this.mailServerPolicy?.maxMethodCalls ?? DEFAULT_JMAP_MAX_METHOD_CALLS
    );
  }

  async getAccountSettings(
    session: JmapSession,
  ): Promise<Record<string, unknown>> {
    const accountId = this.requirePrimaryAccountId(session);
    const envelope = await this.call(
      session,
      ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
      [["x:AccountSettings/get", { accountId, ids: ["singleton"] }, "c1"]],
    );
    const result = this.getMethodResult<{
      list?: Array<Record<string, unknown>>;
    }>(envelope, "x:AccountSettings/get");

    return result.list?.[0] ?? { encryptionAtRest: { "@type": "Disabled" } };
  }

  /** Asks the API to turn off encrypt-on-append; it writes Stalwart's current settings under the key-rotation lock. */
  protected abstract disableAppendEncryptionOnServer(): Promise<unknown>;

  /** Stalwart's encryptOnAppend re-encrypts submissions with the user's PGP key, breaking external delivery. */
  async ensureEncryptOnAppendDisabled(session: JmapSession): Promise<void> {
    if (!encryptsOnAppend(await this.getAccountSettings(session))) {
      return;
    }
    // Settings read here before a key rotation must never be written back, or the replaced key would return.
    await this.disableAppendEncryptionOnServer();
  }

  async getStalwartPolicySingletons(session: JmapSession): Promise<{
    emailSettings: Record<string, unknown> | null;
    jmapSettings: Record<string, unknown> | null;
  }> {
    try {
      const envelope = await this.call(
        session,
        ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
        [
          [
            "x:Email/get",
            {
              ids: ["singleton"],
              properties: [...STALWART_EMAIL_POLICY_PROPERTIES],
            },
            "e1",
          ],
          [
            "x:Jmap/get",
            {
              ids: ["singleton"],
              properties: [...STALWART_JMAP_POLICY_PROPERTIES],
            },
            "j1",
          ],
        ],
      );
      const emailResult = this.getMethodResult<{
        list?: Array<Record<string, unknown>>;
      }>(envelope, "x:Email/get");
      const jmapResult = this.getMethodResult<{
        list?: Array<Record<string, unknown>>;
      }>(envelope, "x:Jmap/get");
      return {
        emailSettings: emailResult.list?.[0] ?? null,
        jmapSettings: jmapResult.list?.[0] ?? null,
      };
    } catch {
      return { emailSettings: null, jmapSettings: null };
    }
  }

  async getMailboxes(session: JmapSession): Promise<JmapMailbox[]> {
    const accountId = this.requirePrimaryAccountId(session);
    const cipher = await this.getMailboxNameCipher().catch(() => null);
    const properties = ["id", "name", "role", "parentId", "sortOrder"];
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      ["Mailbox/get", { accountId, properties }, "c1"],
    ]);
    const result = this.getMethodResult<{ list?: JmapMailbox[]; state?: string }>(
      envelope,
      "Mailbox/get",
    );
    return this.readMailboxes(session, result.list ?? [], result.state, cipher);
  }

  protected async readMailboxes(
    session: JmapSession,
    mailboxes: JmapMailbox[],
    state?: string,
    cipher: MailboxNameCipher | null = null,
  ): Promise<JmapMailbox[]> {
    if (cipher?.isCurrent && !cipher.isCurrent()) return [];
    if (cipher && state) {
      let migrate = this.mailboxNameMigrations.get(cipher);
      if (!migrate) {
        migrate = createMailboxNameMigration(cipher);
        this.mailboxNameMigrations.set(cipher, migrate);
      }
      const accountId = this.requirePrimaryAccountId(session);
      const isCurrent = () => cipher.isCurrent?.() ?? true;
      migrate(mailboxes, state, async (ifInState, update) => {
        if (!isCurrent()) return null;
        const envelope = await this.callMailboxNameMigration(
          session,
          [["Mailbox/set", { accountId, ifInState, update }, "mn1"]],
          isCurrent,
        );
        if (!isCurrent()) return null;
        assertSuccessfulJmapResponses(envelope, "Mailbox/set");
        return this.getMethodResult<{ newState?: string }>(
          envelope,
          "Mailbox/set",
        ).newState ?? null;
      }).catch(() => {
        if (isCurrent()) this.log.warn("Could not encrypt folder names");
      });
    }
    const opened = await openMailboxNames(mailboxes, cipher).catch(() => null);
    if (cipher?.isCurrent && !cipher.isCurrent()) return [];
    return opened ?? openMailboxNames(mailboxes, null);
  }

  /** How many messages in every folder only an earlier mail key opens; the result holds totals, never an id. */
  countMessageKeyUse(
    session: JmapSession,
    options: {
      readUse: (starts: Uint8Array[]) => Promise<MailStartUse[]>;
      signal: AbortSignal;
      onProgress?: (count: MailKeyUseCount) => void;
    },
  ): Promise<MailKeyUseCount> {
    return countMailKeyUse({
      ...options,
      accountId: this.requirePrimaryAccountId(session),
      call: async (methodCalls) => {
        const { signal } = options;
        const envelope = await this.call(session, BLOB_CAPABILITIES, methodCalls, () => !signal.aborted);
        signal.throwIfAborted();
        return envelope.methodResponses ?? [];
      },
    });
  }

  /** Which key each custom folder name opens with, read again from the server and changing nothing. */
  async countMailboxNameKeyUse(session: JmapSession): Promise<MailboxNameInventory> {
    const cipher = await this.getMailboxNameCipher();
    if (!cipher?.inspect) throw new Error("Unlock your encrypted data to check folder names.");
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      ["Mailbox/get", { accountId: this.requirePrimaryAccountId(session), properties: ["id", "name", "role"] }, "c1"],
    ]);
    const { list = [] } = this.getMethodResult<{ list?: JmapMailbox[] }>(envelope, "Mailbox/get");
    const count: MailboxNameInventory = { current: 0, historical: 0, plaintext: 0, unreadable: 0 };
    for (const mailbox of list.filter(isCustomMailbox)) count[(await cipher.inspect(mailbox.name)).kind] += 1;
    return count;
  }

  private async sealMailboxName(name: string): Promise<string> {
    const cipher = await this.getMailboxNameCipher();
    if (!cipher) throw new Error("Unlock your encrypted data to name folders.");
    return cipher.seal(name);
  }

  private async setMailboxes(
    session: JmapSession,
    args: Record<string, unknown>,
  ) {
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      ["Mailbox/set", args, "c1"],
    ]);
    assertSuccessfulJmapResponses(envelope, "Mailbox/set");
    return this.getMethodResult<{ created?: Record<string, JmapMailbox> }>(
      envelope,
      "Mailbox/set",
    );
  }

  async createMailbox(
    session: JmapSession,
    name: string,
    role?: string | null,
  ): Promise<JmapMailbox> {
    const accountId = this.requirePrimaryAccountId(session);
    const mailbox = role
      ? { name, role }
      : { name: await this.sealMailboxName(name) };
    const result = await this.setMailboxes(session, {
      accountId,
      create: { new: mailbox },
    });
    const created = result.created?.new;
    if (!created) throw new Error("Mailbox was not created.");
    return { ...created, name, role: role ?? created.role ?? null };
  }

  /** Returns the Archive folder, creating it the first time mail is archived; one another device just made is reused. */
  async ensureArchiveMailbox(
    session: JmapSession,
    mailboxes: readonly JmapMailbox[],
  ): Promise<JmapMailbox> {
    const isArchive = (mailbox: JmapMailbox) =>
      mailbox.role?.toLowerCase() === "archive";
    const known = mailboxes.find(isArchive);
    if (known) return known;
    try {
      return await this.createMailbox(session, "Archive", "archive");
    } catch (error) {
      const made = (await this.getMailboxes(session)).find(isArchive);
      if (made) return made;
      throw error;
    }
  }

  async renameMailbox(
    session: JmapSession,
    mailboxId: string,
    name: string,
  ): Promise<void> {
    const accountId = this.requirePrimaryAccountId(session);
    const sealed = await this.sealMailboxName(name);
    await this.setMailboxes(session, {
      accountId,
      update: { [mailboxId]: { name: sealed } },
    });
  }

  async deleteMailbox(session: JmapSession, mailboxId: string): Promise<void> {
    const accountId = this.requirePrimaryAccountId(session);
    await this.setMailboxes(session, { accountId, destroy: [mailboxId] });
  }

  async updateMailboxSortOrders(
    session: JmapSession,
    updates: { id: string; sortOrder: number }[],
  ): Promise<void> {
    if (!updates.length) return;
    const accountId = this.requirePrimaryAccountId(session);
    const update = Object.fromEntries(
      updates.map(({ id, sortOrder }) => [id, { sortOrder }]),
    );
    await this.setMailboxes(session, { accountId, update });
  }

  async getIdentities(session: JmapSession): Promise<JmapIdentity[]> {
    const accountId = this.requirePrimaryAccountId(session);
    const properties = [
      "id",
      "email",
      "name",
      "textSignature",
      "htmlSignature",
    ];
    const envelope = await this.call(
      session,
      [...MAIL_CAPABILITIES, "urn:ietf:params:jmap:submission"],
      [["Identity/get", { accountId, properties }, "c1"]],
    );
    return (
      this.getMethodResult<{ list?: JmapIdentity[] }>(envelope, "Identity/get")
        .list ?? []
    );
  }

  private async maskedAddressCipher(): Promise<MailboxNameCipher | null> {
    return (await this.getMailboxNameCipher())?.withAad(MASKED_ADDRESS_DETAILS_AAD) ?? null;
  }

  private async sealMaskedAddress(draft: MaskedAddressDraft, previous: MaskedAddressDetails | null) {
    const cipher = await this.maskedAddressCipher();
    if (!cipher) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.locked);
    return sealMaskedAddressDetails(draft, previous, cipher);
  }

  private async setMaskedAddresses(session: JmapSession, calls: JmapMethodCallLike[]): Promise<unknown> {
    const envelope = await this.call(session, MASKED_ADDRESS_USING, calls);
    assertSuccessfulJmapResponses(envelope, "Masked address");
    return this.getMethodResult<unknown>(envelope, "x:MaskedEmail/set");
  }

  private async listMaskedAddresses(session: JmapSession): Promise<unknown> {
    const calls = [buildMaskedAddressGetCall(this.requirePrimaryAccountId(session))];
    return this.getMethodResult<unknown>(await this.call(session, MASKED_ADDRESS_USING, calls), "x:MaskedEmail/get");
  }

  async getMaskedAddresses(session: JmapSession): Promise<MaskedAddress[]> {
    const cipher = await this.maskedAddressCipher();
    return readMaskedAddresses(await this.listMaskedAddresses(session), cipher);
  }

  /** Resolves to the new address's id; the address itself comes back with the list. */
  async createMaskedAddress(
    session: JmapSession,
    input: MaskedAddressDraft & { expiry: MaskedAddressExpiry },
  ): Promise<string> {
    const hasText = Boolean(input.label.trim() || input.note.trim());
    // Sealed even when empty: this text is how an address is recognised when the answer that it was made gets lost.
    const sealedDetails = hasText || (await this.maskedAddressCipher()) ? await this.sealMaskedAddress(input, null) : null;
    const calls = buildMaskedAddressCreateCalls(this.requirePrimaryAccountId(session), {
      sealedDetails,
      expiry: input.expiry,
      now: Date.now(),
    });
    return this.setMaskedAddresses(session, calls).then(parseCreatedMaskedAddressId, async (error: unknown) => {
      // Only the answer may be lost, and trying again would then make a second address.
      const made = sealedDetails
        ? await this.listMaskedAddresses(session)
            .then((listed) => findMaskedAddressId(listed, sealedDetails))
            .catch(() => undefined)
        : undefined;
      if (!made) throw error;
      return made;
    });
  }

  async setMaskedAddressEnabled(session: JmapSession, id: string, enabled: boolean): Promise<void> {
    await this.setMaskedAddresses(session, [
      buildMaskedAddressUpdateCall(this.requirePrimaryAccountId(session), id, { enabled }),
    ]);
  }

  async updateMaskedAddressDetails(
    session: JmapSession,
    address: MaskedAddress,
    draft: MaskedAddressDraft,
  ): Promise<void> {
    if (!address.details) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.unreadable);
    const stored = (await this.getMaskedAddresses(session)).find(({ id }) => id === address.id);
    if (!stored) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.deletedElsewhere);
    if (!stored.details) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.changedElsewhere);
    const sealedDetails = await this.sealMaskedAddress(
      mergeMaskedAddressDraft(stored.details, address.details, draft),
      stored.details,
    );
    await this.setMaskedAddresses(session, [
      buildMaskedAddressUpdateCall(this.requirePrimaryAccountId(session), address.id, { sealedDetails }),
    ]);
  }

  async deleteMaskedAddress(session: JmapSession, id: string): Promise<void> {
    const calls = [buildMaskedAddressDestroyCall(this.requirePrimaryAccountId(session), id)];
    await this.setMaskedAddresses(session, calls).catch((error: unknown) => {
      // Already deleted, by another device or by a request whose answer was lost.
      if (!(error instanceof MailServerError && error.type === "notFound")) throw error;
    });
  }

  async getVacationResponse(
    session: JmapSession,
  ): Promise<VacationResponse | null> {
    const accountId = vacationResponseAccountId(
      session,
      this.requirePrimaryAccountId(session),
    );
    const envelope = await this.call(session, VACATION_RESPONSE_USING, [
      buildVacationResponseGetCall(accountId),
    ]);
    return parseVacationResponseGet(
      this.getMethodResult<unknown>(envelope, "VacationResponse/get"),
    );
  }

  async setVacationResponse(
    session: JmapSession,
    update: VacationResponseUpdate,
  ): Promise<void> {
    const accountId = vacationResponseAccountId(
      session,
      this.requirePrimaryAccountId(session),
    );
    const envelope = await this.call(session, VACATION_RESPONSE_USING, [
      buildVacationResponseSetCall(accountId, update),
    ]);
    assertVacationResponseSet(
      this.getMethodResult<unknown>(envelope, "VacationResponse/set"),
    );
  }

  /** Sender lists and rules in the order the server applies them. */
  async getMailFilters(session: JmapSession): Promise<MailFilters> {
    const { read } = await this.sendMailFilterCalls(session, this.requirePrimaryAccountId(session), []);
    return read();
  }

  /** Reads the filters after `calls`; the caller opens that part itself, because a save can be confirmed without it. */
  private async sendMailFilterCalls(session: JmapSession, accountId: string, calls: JmapMethodCallLike[]) {
    const cipher = await this.getMailboxNameCipher().catch(() => null);
    const { methodResponses: responses = [] } = await this.call(session, MAIL_FILTERS_USING, [...calls, ...buildMailFiltersGetCalls(accountId)]);
    const read = async (): Promise<MailFilters> => {
      const { list, state } = parseMailFilterFolders(responses);
      return parseMailFilters(responses, await this.readMailboxes(session, list, state, cipher));
    };
    return { responses, read };
  }

  /** Applies one change to what the server holds now, not to what a screen loaded earlier; null once it is saved but can't be read back. */
  async changeMailFilters(session: JmapSession, change: MailFilterChange): Promise<MailFilters | null> {
    const accountId = this.requirePrimaryAccountId(session);
    const isRule = change.type !== "sender" && change.type !== "removeSender";
    let stored = await this.getMailFilters(session);
    let ruleSaved = false;
    let conflicts = 0;
    for (let requests = 0; ; requests += 1) {
      if (stored.otherScript) throw new MailFilterError(MAIL_FILTERS_OTHER_SCRIPT);
      const [calls, ...later] = remainingMailFilterCalls(accountId, stored, change, ruleSaved);
      // Moving a sender takes two requests; the others make up for what another device saved in between.
      const isLast = requests === 4 || conflicts > 1;
      if (!calls || (isLast && ruleSaved)) return stored;
      if (isLast) throw new MailFilterError(MAIL_FILTERS_CHANGED_MEANWHILE);
      const { responses, read } = await this.sendMailFilterCalls(session, accountId, onlyInMailFilterState(accountId, stored.state, calls));
      const saved = confirmMailFiltersSet(calls, responses);
      if (!saved) conflicts += 1;
      ruleSaved ||= saved && isRule;
      const next = await read()
        .catch(() => this.getMailFilters(session))
        .catch((error: unknown) => {
          if (saved && later.length === 0) return null;
          throw error;
        });
      if (!next) return null;
      stored = next;
    }
  }

  private emailQuery(
    accountId: string,
    query: MailboxQuery,
  ): JmapMethodCallLike {
    return [
      "Email/query",
      {
        accountId,
        ...query,
        sort: [{ property: "receivedAt", isAscending: false }],
      },
      "q1",
    ];
  }

  async getMailboxMessages(
    session: JmapSession,
    mailboxId: string,
    options: { limit?: number; position?: number } = {},
  ): Promise<MailboxPage> {
    const { limit = this.getDefaultMailboxPageSize(), position = 0 } = options;
    return this.queryMessages(
      session,
      { filter: { inMailbox: mailboxId }, limit, position, calculateTotal: true },
      this.emailViews.row,
    );
  }

  /** The page behind the last of these rows, however much mail came in or left above it since. */
  async getMailboxMessagesAfter(
    session: JmapSession,
    mailboxId: string,
    loaded: { id: string }[],
    limit: number,
  ): Promise<MailboxPage> {
    const readBehind = (rows: { id: string }[], stepBack: number): Promise<MailboxPage> => {
      const last = rows.at(-1);
      if (!last) return this.getMailboxMessages(session, mailboxId, { limit });
      return this.queryMessages(
        session,
        { filter: { inMailbox: mailboxId }, limit, anchor: last.id, anchorOffset: 1, calculateTotal: true },
        this.emailViews.row,
      ).catch((error: unknown) => {
        // Another device took that row out of the folder, and maybe many before it, which this one has not heard yet.
        if (!(error instanceof MailServerError && error.type === "anchorNotFound")) throw error;
        return readBehind(rows.slice(0, -stepBack), stepBack * 2);
      });
    };
    return readBehind(loaded, 1);
  }

  async searchMailboxMessages(
    session: JmapSession,
    mailboxId: string,
    query: string,
    limit = this.getDefaultSearchPageSize(),
  ): Promise<{ messages: JmapEmailMessage[]; total: number }> {
    return this.queryMessages(
      session,
      { filter: { inMailbox: mailboxId, text: toJmapTextQuery(query) }, limit, position: 0 },
      this.emailViews.search,
      query,
    );
  }

  async searchMailboxMessagesWithFilter(
    session: JmapSession,
    mailboxId: string,
    filter: Record<string, unknown>,
    limit = this.getDefaultSearchPageSize(),
    position = 0,
  ): Promise<MailboxPage> {
    return this.queryMessages(
      session,
      {
        filter: filter.inMailbox || filter.operator ? filter : { inMailbox: mailboxId, ...filter },
        limit,
        position,
        calculateTotal: true,
      },
      this.emailViews.search,
      extractTextQueryFromJmapFilter(filter),
    );
  }

  async getMailboxMessagesForIndex(
    session: JmapSession,
    mailboxId: string,
    options: { limit?: number; position?: number } = {},
  ): Promise<{
    messages: JmapEmailMessage[];
    total: number;
    queryState?: string;
  }> {
    const { limit = this.getDefaultMailboxPageSize(), position = 0 } = options;
    return this.queryMessages(
      session,
      { filter: { inMailbox: mailboxId }, limit, position, calculateTotal: true },
      this.emailViews.index,
    );
  }

  protected async readMessages(
    session: JmapSession,
    ids: string[],
    view: "row" | "detail",
  ): Promise<JmapEmailMessage[]> {
    const { list } = await this.getEmails<JmapEmailMessage>(session, ids, emailGetArgs(this.emailViews[view]));
    return list;
  }

  protected async queryMessages(
    session: JmapSession,
    query: MailboxQuery,
    view: EmailView,
    searchText?: string | null,
  ): Promise<MailboxPage & { queryState?: string }> {
    const accountId = this.requirePrimaryAccountId(session);
    const get = emailGetArgs(view);
    const calls = [this.emailQuery(accountId, query)];
    // A result reference must fit in the same request as its query and cannot be paged.
    const batch = this.getMaxMethodCalls() >= 2 && query.limit <= this.getEmailGetChunkSize();
    if (batch) {
      calls.push(["Email/get", {
        accountId,
        "#ids": { resultOf: "q1", name: "Email/query", path: "/ids" },
        ...get,
      }, "g1"]);
    }
    const envelope = await this.call(session, MAIL_CAPABILITIES, calls);
    assertSuccessfulJmapResponses(envelope, "Load messages");
    const { ids = [], total = 0, position = query.position ?? 0, queryState } = this.getMethodResult<{
      ids?: string[];
      total?: number;
      position?: number;
      queryState?: string;
    }>(envelope, "Email/query");
    const { list = [] } = batch
      ? this.getMethodResult<{ list?: JmapEmailMessage[] }>(envelope, "Email/get")
      : await this.getEmails<JmapEmailMessage>(session, ids, get);
    const messages = list.every((message, index) => message.id === ids[index])
      ? list
      : orderByIds(list, ids);
    return {
      messages: searchText ? sortMailMessagesBySearchRelevance(messages, searchText) : messages,
      total,
      hasMore: ids.length > 0 && position + ids.length < total,
      ...(query.calculateTotal && queryState !== undefined && { queryState }),
    };
  }

  async getMailboxMessageIds(
    session: JmapSession,
    mailboxId: string,
    {
      limit = this.getDefaultMailboxPageSize(),
      position = 0,
      calculateTotal,
    }: { limit?: number; position?: number; calculateTotal?: boolean } = {},
  ): Promise<{ ids: string[]; total: number; queryState?: string }> {
    const accountId = this.requirePrimaryAccountId(session);
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      this.emailQuery(accountId, {
        filter: { inMailbox: mailboxId },
        limit,
        position,
        calculateTotal,
      }),
    ]);
    const result = this.getMethodResult<{
      ids?: string[];
      total?: number;
      queryState?: string;
    }>(envelope, "Email/query");
    return {
      ids: result.ids ?? [],
      total: result.total ?? 0,
      queryState: result.queryState,
    };
  }

  private async readThreadRows(session: JmapSession, threadIds: string[]) {
    const accountId = this.requirePrimaryAccountId(session);
    const batch = this.getMaxMethodCalls() >= 2;
    const calls: JmapMethodCallLike[] = [
      ["Thread/get", { accountId, ids: threadIds }, "c1"],
    ];
    if (batch) {
      calls.push(["Email/get", {
        accountId,
        "#ids": { resultOf: "c1", name: "Thread/get", path: "/list/*/emailIds" },
        properties: this.emailViews.row.properties,
      }, "g1"]);
    }
    const envelope = await this.call(session, MAIL_CAPABILITIES, calls);
    const threads = this.getMethodResult<{
      list?: { id: string; emailIds?: string[] }[];
    }>(envelope, "Thread/get").list ?? [];
    // A result reference cannot be chunked until the server has returned the thread ids.
    const needsExplicitIds = !batch || envelope.methodResponses?.some(
      ([method, error, id]) => id === "g1" && method === "error" &&
        (error.type === "requestTooLarge" || error.type === "invalidResultReference" || error.type === "invalidArguments"),
    );
    if (needsExplicitIds) {
      const ids = threads.flatMap((thread) => thread.emailIds ?? []);
      return { threads, messages: await this.readMessages(session, ids, "row") };
    }
    assertSuccessfulJmapResponses(envelope, "Load messages");
    const messages = this.getMethodResult<{ list?: JmapEmailMessage[] }>(envelope, "Email/get").list ?? [];
    return { threads, messages };
  }

  async getThreadMessages(session: JmapSession, threadId: string): Promise<JmapEmailMessage[]> {
    return (await this.readThreadRows(session, [threadId])).messages;
  }

  async getThreadsMessages(
    session: JmapSession,
    threadIds: string[],
  ): Promise<Map<string, JmapEmailMessage[]>> {
    const byThread = new Map<string, JmapEmailMessage[]>();
    const pages = await Promise.all(
      chunkArray(threadIds, this.getEmailGetChunkSize()).map((ids) => this.readThreadRows(session, ids)),
    );
    for (const { threads, messages } of pages) {
      const byId = new Map(messages.map((message) => [message.id, message]));
      for (const thread of threads) {
        const rows = (thread.emailIds ?? []).flatMap((id) => {
          const message = byId.get(id);
          return message ? [message] : [];
        });
        byThread.set(thread.id, rows);
      }
    }
    return byThread;
  }

  async getEmailChanges(
    session: JmapSession,
    sinceState: string,
    options: { maxChanges?: number } = {},
  ): Promise<JmapEmailChanges> {
    const accountId = this.requirePrimaryAccountId(session);
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      [
        "Email/changes",
        { accountId, sinceState, maxChanges: options.maxChanges ?? 500 },
        "c1",
      ],
    ]);
    const result = this.getMethodResult<Partial<JmapEmailChanges>>(
      envelope,
      "Email/changes",
    );

    return {
      oldState: result.oldState ?? sinceState,
      newState: result.newState ?? sinceState,
      hasMoreChanges: result.hasMoreChanges,
      created: result.created ?? [],
      updated: result.updated ?? [],
      destroyed: result.destroyed ?? [],
    };
  }

  async cancelHeldSubmission(
    session: JmapSession,
    input: {
      submissionId: string;
      copyEmailId: string;
      draftsMailboxId: string;
    },
  ): Promise<HeldSubmissionCancelResult> {
    const mailAccountId = this.requirePrimaryAccountId(session);
    return cancelHeldJmapSubmission({
      ...input,
      mailAccountId,
      submissionAccountId: getSubmissionAccountId(session, mailAccountId),
      request: (using, calls) => this.call(session, using, calls),
      onMoveError: (error) => {
        this.log.warn(
          "Canceled send move to Drafts failed",
          sanitizeContext({ error }),
        );
      },
    });
  }

  async moveCanceledSendToDrafts(
    session: JmapSession,
    input: { copyEmailId: string; draftsMailboxId: string },
  ): Promise<void> {
    return moveCanceledJmapCopyToDrafts({
      ...input,
      mailAccountId: this.requirePrimaryAccountId(session),
      request: (using, calls) => this.call(session, using, calls),
    });
  }

  async listScheduledSends(session: JmapSession): Promise<ScheduledMailSend[]> {
    const mailAccountId = this.requirePrimaryAccountId(session);
    return listScheduledJmapSends({
      mailAccountId,
      submissionAccountId: getSubmissionAccountId(session, mailAccountId),
      request: (using, calls) => this.call(session, using, calls),
    });
  }

  /** The sealed copy of a scheduled send, by the keyword it carries; empty when it has none. */
  async findScheduledCopy(session: JmapSession, submissionId: string): Promise<string> {
    const sends = await this.listScheduledSends(session);
    return sends.find((send) => send.submissionId === submissionId)?.emailId ?? "";
  }

  async saveDraft(session: JmapSession, input: JmapDraft): Promise<string> {
    await this.syncMailServerPolicy(session);

    return saveJmapDraft(input, {
      accountId: this.requirePrimaryAccountId(session),
      policy: this.mailServerPolicy,
      request: (using, calls) => this.call(session, using, calls),
      staleDrafts: this.staleDrafts,
      onCleanupError: (error) => {
        this.log.warn("Older draft cleanup failed", sanitizeContext({ error }));
      },
    });
  }

  /** Brings a message's uploaded blobs up to date just before it is sent. */
  protected async refreshOutgoingBlobs(
    _session: JmapSession,
    input: ScopedOutgoingJmapMessage,
  ): Promise<ScopedOutgoingJmapMessage> {
    return input;
  }

  async sendMessage(
    session: JmapSession,
    input: ScopedOutgoingJmapMessage,
  ): Promise<SentJmapMessage> {
    assertMailSendCurrent(input);
    const attempt = getMailSendAttemptStore(this.requirePrimaryAccountId(session)).get(input.sendScope, input.fromEmail);
    return withMailSendCommand(attempt, async () => {
      const guardedInput = { ...input, isCurrent: () => !attempt.cancelled && (input.isCurrent?.() ?? true) };
      await this.syncMailServerPolicy(session);
      assertMailSendCurrent(guardedInput);

      // A submission that was never answered is only looked up, so its files are not needed again.
      const outgoing = attempt.mayHaveSubmitted ? guardedInput : await this.refreshOutgoingBlobs(session, guardedInput);
      return sendJmapMessage(outgoing, {
        ...this.sendContext(session, attempt, guardedInput.isCurrent),
        uploadMessage: (wire) =>
          this.uploadMessageWire(session, wire, guardedInput.isCurrent),
      });
    });
  }

  private sendContext(session: JmapSession, attempt: MailSendAttempt, isCurrent: () => boolean) {
    const mailAccountId = this.requirePrimaryAccountId(session);
    return {
      attempt,
      mailAccountId,
      submissionAccountId: getSubmissionAccountId(session, mailAccountId),
      policy: this.mailServerPolicy,
      request: (using: string[], calls: JmapMethodCallLike[]) => this.call(session, using, calls, isCurrent),
      onCleanupError: (error: unknown) => {
        this.log.warn("Sent mail cleanup failed", sanitizeContext({ error }));
      },
    };
  }

  /** Settles what an earlier launch submitted; null while the server cannot say whether it took the message. */
  async confirmSend(
    session: JmapSession,
    record: MailSendRecord,
    input: Parameters<typeof confirmJmapSend>[0] & { sendScope: string },
  ): Promise<SentJmapMessage | null> {
    const store = getMailSendAttemptStore(this.requirePrimaryAccountId(session));
    store.restore(input.sendScope, record);
    const attempt = store.get(input.sendScope, "");
    return withMailSendCommand(attempt, () => {
      const guardedInput = { ...input, isCurrent: () => !attempt.cancelled && (input.isCurrent?.() ?? true) };
      return confirmJmapSend(guardedInput, this.sendContext(session, attempt, guardedInput.isCurrent));
    });
  }

  protected async applyEmailSet(
    session: JmapSession,
    method: JmapEmailSetMethodCall,
    context: string,
  ): Promise<void> {
    const envelope = await this.call(session, MAIL_CAPABILITIES, [method]);
    assertSuccessfulJmapResponses(envelope, context);
  }

  moveToMailbox(
    session: JmapSession,
    messageId: string,
    targetMailboxId: string,
  ): Promise<void> {
    return this.bulkMoveToMailbox(session, [messageId], targetMailboxId);
  }

  async bulkMoveToMailbox(
    session: JmapSession,
    messageIds: string[],
    targetMailboxId: string,
  ): Promise<void> {
    if (!messageIds.length) return;
    const method = buildEmailMoveMethodCall(
      this.requirePrimaryAccountId(session),
      messageIds,
      targetMailboxId,
    );
    await this.applyEmailSet(session, method, "Move messages");
  }

  /** Moves mail and tells which folders the server had it in until then, so that Undo never relies on a list that may be old, and which of it moved or was refused; about the rest there was no answer. */
  async moveMessages(
    session: JmapSession,
    messageIds: string[],
    targetMailboxId: string,
  ): Promise<{ origins: MailMailboxRestore[]; moved: string[]; refused: string[]; error: unknown }> {
    const accountId = this.requirePrimaryAccountId(session);
    const origins: MailMailboxRestore[] = [];
    const moved: string[] = [];
    const refused: string[] = [];
    const moveChunk = async (ids: string[]) => {
      // Always one request, because `call` may split two calls and send the move before the read.
      const envelope = reportStoreReachability(await this.executeCall(session, MAIL_CAPABILITIES, [
        ["Email/get", { accountId, ids, properties: ["id", "mailboxIds"] }, "g1"],
        buildEmailMoveMethodCall(accountId, ids, targetMailboxId),
      ]));
      const { list } = this.getMethodResult<{ list: MailMailboxRestore[] }>(envelope, "Email/get");
      origins.push(...list.map(({ id, mailboxIds }) => ({ id, mailboxIds })));
      const [, answer] = envelope.methodResponses?.find(([name]) => name === "Email/set") ?? [];
      moved.push(...Object.keys(answer?.updated ?? {}));
      refused.push(...Object.keys(answer?.notUpdated ?? {}));
      return findJmapResponseError(envelope, "Move messages");
    };
    for (const ids of chunkArray(messageIds, this.getEmailGetChunkSize())) {
      const error = await moveChunk(ids).catch((failure: unknown) => failure);
      if (error) return { origins, moved, refused, error };
    }
    return { origins, moved, refused, error: null };
  }

  /** Undo for a move: puts back every message still where the move left it, and returns the others with the folders they are in now. */
  async restoreMessageMailboxes(
    session: JmapSession,
    restores: MailMailboxRestore[],
    movedTo: string,
  ): Promise<MailMailboxRestore[]> {
    const accountId = this.requirePrimaryAccountId(session);
    const originals = new Map(restores.map((restore) => [restore.id, restore]));
    const left = await this.changeUnmoved(
      session,
      [...originals.keys()],
      (folders) => mailFoldersKey(folders) === mailFoldersKey({ [movedTo]: true }),
      (ids, state) =>
        buildEmailRestoreMailboxesMethodCall(accountId, ids.flatMap((id) => originals.get(id) ?? []), state),
      "Restore messages",
    );
    return left.filter(({ id, mailboxIds }) => mailFoldersKey(mailboxIds) !== mailFoldersKey(originals.get(id)?.mailboxIds));
  }

  /** Deletes for good only the mail that is still in this folder, and returns the others with the folders they are in now. */
  async destroyMessagesIn(session: JmapSession, messageIds: string[], mailboxId: string): Promise<MailMailboxRestore[]> {
    const accountId = this.requirePrimaryAccountId(session);
    return this.changeUnmoved(
      session,
      messageIds,
      (folders) => folders[mailboxId] === true,
      (ids, state) => buildEmailDestroyMethodCall(accountId, ids, state),
      "Delete messages",
    );
  }

  /** Changes the mail whose folders still allow it, and only if nothing changed since they were read, so a move made on another device is never overwritten; returns the rest. */
  private async changeUnmoved(
    session: JmapSession,
    messageIds: string[],
    isChangeable: (mailboxIds: Record<string, boolean>) => boolean,
    change: (ids: string[], ifInState: string) => JmapEmailSetMethodCall,
    context: string,
  ): Promise<MailMailboxRestore[]> {
    const accountId = this.requirePrimaryAccountId(session);
    const left: MailMailboxRestore[] = [];
    const changeChunk = async (ids: string[], attempt: number): Promise<void> => {
      const envelope = await this.call(session, MAIL_CAPABILITIES, [
        ["Email/get", { accountId, ids, properties: ["id", "mailboxIds"] }, "c1"],
      ]);
      const { state, list } = this.getMethodResult<{ state: string; list: MailMailboxRestore[] }>(envelope, "Email/get");
      const folders = new Map(list.map((message) => [message.id, message.mailboxIds]));
      const isUnmoved = (id: string) => isChangeable(folders.get(id) ?? {});
      const unmoved = ids.filter(isUnmoved);
      if (unmoved.length > 0) {
        const answer = await this.call(session, MAIL_CAPABILITIES, [change(unmoved, state)]);
        const error = findJmapResponseError(answer, context);
        const hasChanged = error instanceof MailServerError && error.type === "stateMismatch";
        if (hasChanged && attempt < MAX_UNMOVED_ATTEMPTS) return changeChunk(ids, attempt + 1);
        if (error) throw error;
      }
      left.push(...ids.filter((id) => !isUnmoved(id)).map((id) => ({ id, mailboxIds: folders.get(id) ?? {} })));
    };
    for (const chunk of chunkArray(messageIds, this.getEmailGetChunkSize())) await changeChunk(chunk, 1);
    return left;
  }

  /** Deletes for good what is in a folder now; mail that comes in once `onListed` was called stays, and so does what left the folder first, which is returned with where it is. */
  async emptyMailbox(
    session: JmapSession,
    mailboxId: string,
    onListed?: () => void,
  ): Promise<{ deletedIds: string[]; left: MailMailboxRestore[] }> {
    const ids = await this.listMailboxIds(session, mailboxId);
    onListed?.();
    const left: MailMailboxRestore[] = [];
    for (const batch of chunkArray(ids, EMPTY_MAILBOX_BATCH_SIZE))
      left.push(...(await this.destroyMessagesIn(session, batch, mailboxId)));
    const leftIds = new Set(left.map(({ id }) => id));
    return { deletedIds: ids.filter((id) => !leftIds.has(id)), left };
  }

  private async listMailboxIds(session: JmapSession, mailboxId: string): Promise<string[]> {
    const ids = new Set<string>();
    for (;;) {
      const position = ids.size;
      const page = await this.getMailboxMessageIds(session, mailboxId, {
        limit: MAILBOX_IDS_PAGE_SIZE,
        position,
        calculateTotal: true,
      });
      for (const id of page.ids) ids.add(id);
      if (ids.size === position || ids.size >= page.total) return [...ids];
    }
  }

  async markMailboxAsRead(
    session: JmapSession,
    mailboxId: string,
  ): Promise<number> {
    const accountId = this.requirePrimaryAccountId(session);
    return drainMailboxInBatches({
      listIds: async (limit) => {
        const envelope = await this.call(session, MAIL_CAPABILITIES, [
          buildUnreadMailboxQueryMethodCall(accountId, mailboxId, limit),
        ]);
        return (
          this.getMethodResult<{ ids?: string[] }>(envelope, "Email/query")
            .ids ?? []
        );
      },
      apply: (ids) => this.bulkMarkAsRead(session, ids),
    });
  }

  markAsRead(session: JmapSession, messageId: string): Promise<void> {
    return this.bulkMarkAsRead(session, [messageId]);
  }

  markAsUnread(session: JmapSession, messageId: string): Promise<void> {
    return this.bulkMarkAsUnread(session, [messageId]);
  }

  bulkMarkAsRead(session: JmapSession, messageIds: string[]): Promise<void> {
    return this.bulkSetKeyword(session, messageIds, "$seen", true);
  }

  bulkMarkAsUnread(session: JmapSession, messageIds: string[]): Promise<void> {
    return this.bulkSetKeyword(session, messageIds, "$seen", false);
  }

  toggleFlagged(
    session: JmapSession,
    messageId: string,
    flagged: boolean,
  ): Promise<void> {
    return this.setMessageKeyword(session, messageId, "$flagged", flagged);
  }

  setMessageLabel(
    session: JmapSession,
    messageId: string,
    labelId: string,
    assigned: boolean,
  ): Promise<void> {
    return this.setMessageKeyword(
      session,
      messageId,
      `label:${labelId}`,
      assigned,
    );
  }

  setMessageKeyword(
    session: JmapSession,
    messageId: string,
    keyword: string,
    enabled: boolean,
  ): Promise<void> {
    return this.bulkSetKeyword(session, [messageId], keyword, enabled);
  }

  async bulkSetKeyword(
    session: JmapSession,
    messageIds: string[],
    keyword: string,
    enabled: boolean,
  ): Promise<void> {
    if (!messageIds.length) return;
    const accountId = this.requirePrimaryAccountId(session);
    const write = (ids: string[]) => this.applyEmailSet(
      session,
      buildEmailKeywordMethodCall(accountId, ids, keyword, enabled),
      keyword === "$seen" && enabled ? "Mark as read" : "Update message keywords",
    );
    const core = session.capabilities?.["urn:ietf:params:jmap:core"];
    const limit = core && typeof core === "object" && "maxObjectsInSet" in core
      ? core.maxObjectsInSet
      : undefined;
    const size = typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
      ? limit
      : this.getEmailGetChunkSize();
    if (messageIds.length <= size) return write(messageIds);
    // A failed mutation refreshes the mailbox, so every outstanding write must finish first.
    const writes = await Promise.allSettled(chunkArray(messageIds, size).map(write));
    for (const result of writes) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}
