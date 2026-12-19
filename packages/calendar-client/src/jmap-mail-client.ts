import { sanitizeContext } from "@workspace/calendar-core/report-redaction";
import type { WorkspaceLogger } from "@workspace/logger";
import {
  assertMailSendCurrent,
  extractTextQueryFromJmapFilter,
  toJmapTextQuery,
  isJmapServerUnavailable,
  reportReachability,
  assertSuccessfulJmapResponses,
  assertVacationResponseSet,
  buildBearerAuthHeader,
  buildEmailDestroyMethodCall,
  buildEmailMarkReadMethodCall,
  buildEmailMoveMethodCall,
  buildUnreadMailboxQueryMethodCall,
  buildVacationResponseGetCall,
  buildVacationResponseSetCall,
  cancelHeldJmapSubmission,
  chunkArray,
  chunkJmapMethodCalls,
  createMailboxNameMigration,
  DEFAULT_JMAP_MAX_METHOD_CALLS,
  drainMailboxInBatches,
  encryptsOnAppend,
  getMailSendAttemptStore,
  getPrimaryMailAccountId,
  getSubmissionAccountId,
  jmapMethodCallsHaveDependencies,
  listScheduledJmapSends,
  moveCanceledJmapCopyToDrafts,
  openMailboxNames,
  parseVacationResponseGet,
  resolveMailboxSearchPageSize,
  resolveMailServerPolicy,
  saveJmapDraft,
  sendJmapMessage,
  sortMailMessagesBySearchRelevance,
  STALWART_EMAIL_POLICY_PROPERTIES,
  STALWART_JMAP_POLICY_PROPERTIES,
  vacationResponseAccountId,
  VACATION_RESPONSE_USING,
  withDraftsSeen,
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
  type MailServerPolicy,
  type MailServerPolicyConfig,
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
  getMailboxNameCipher: () => Promise<MailboxNameCipher | null>;
};

type MailboxQuery = {
  filter: Record<string, unknown>;
  limit: number;
  position: number;
  calculateTotal?: boolean;
};

const MAIL_SERVER_POLICY_REFRESH_TTL_MS = 60_000;
function reportStoreReachability(envelope: JmapEnvelope): JmapEnvelope {
  reportReachability("mail", !isJmapServerUnavailable(envelope.methodResponses));
  return envelope;
}

const MAIL_CAPABILITIES = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
];

export abstract class JmapMailClient {
  protected mailServerPolicy: MailServerPolicy | null = null;
  private mailServerPolicyConfig: Partial<MailServerPolicyConfig> | null = null;
  private mailServerPolicyFetchedAtMs = 0;
  private mailServerPolicyInflight: Promise<MailServerPolicy | null> | null =
    null;
  protected readonly baseUrl: string;
  protected readonly fetcher: JmapFetcher;
  private readonly accessTokenProvider: () => Promise<string> | string;
  protected readonly getMailboxNameCipher: () => Promise<MailboxNameCipher | null>;

  protected constructor(
    input: JmapMailClientInput,
    private readonly log: WorkspaceLogger,
  ) {
    this.baseUrl = input.baseUrl;
    this.fetcher = input.fetcher;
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
  private readonly mailboxNameMigrations = new WeakMap<
    MailboxNameCipher,
    ReturnType<typeof createMailboxNameMigration>
  >();

  protected abstract callMailboxNameMigration(
    session: JmapSession,
    methodCalls: JmapMethodCallLike[],
    isCurrent: () => boolean,
  ): Promise<JmapEnvelope>;

  protected abstract readonly emailViews: {
    search: { properties: readonly string[]; includeBodies?: boolean };
  } & Record<"row" | "index" | "detail", {
    properties: readonly string[];
    bodies?: "text" | "all";
  }>;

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
      throw new Error("No mail access token is available.");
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
        throw new Error(`Mail server is unreachable${detail}.`);
      throw new Error(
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
      throw new Error("No upload URL in JMAP session.");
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
      throw new Error("No download URL in JMAP session.");
    }
    return session.downloadUrl
      .replace("{accountId}", encodeURIComponent(accountId))
      .replace("{blobId}", encodeURIComponent(blobId))
      .replace("{name}", encodeURIComponent(name))
      .replace("{type}", encodeURIComponent(type));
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
      throw new Error("JMAP session did not include a primary mail account.");
    }

    return accountId;
  }

  protected getMethodResult<T>(envelope: JmapEnvelope, methodName: string): T {
    const tuple = (envelope.methodResponses ?? []).find(
      (entry) => entry[0] === methodName,
    );

    if (!tuple) {
      throw new Error(`JMAP response did not include ${methodName}.`);
    }

    const result = tuple[1];
    if (methodName === "Email/get" && Array.isArray(result.list)) {
      return {
        ...result,
        list: withDraftsSeen(result.list as JmapEmailMessage[]),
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
    options: { limit?: number; position?: number; calculateTotal?: boolean } = {},
  ): Promise<{ messages: JmapEmailMessage[]; total: number }> {
    if (options.calculateTotal) return this.queryIndexPage(session, mailboxId, options, this.emailViews.row.properties);
    const { limit = this.getDefaultMailboxPageSize(), position = 0 } = options;
    return this.queryMessages(
      session,
      { filter: { inMailbox: mailboxId }, limit, position },
      { properties: this.emailViews.row.properties },
    );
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
  ): Promise<{ messages: JmapEmailMessage[]; total: number }> {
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
    const { properties, bodies } = this.emailViews.index;
    return this.queryIndexPage(session, mailboxId, options, properties, Boolean(bodies));
  }

  protected async readMessages(
    session: JmapSession,
    ids: string[],
    view: "row" | "index" | "detail",
  ): Promise<JmapEmailMessage[]> {
    const { properties, bodies } = this.emailViews[view];
    const { list } = await this.getEmails<JmapEmailMessage>(session, ids, {
      properties: [...properties],
      ...(bodies ? { fetchTextBodyValues: true, fetchHTMLBodyValues: true } : {}),
      ...(bodies === "all" ? { fetchAllBodyValues: true } : {}),
    });
    return list;
  }

  protected async queryMessages(
    session: JmapSession,
    query: MailboxQuery,
    get: { properties: readonly string[]; includeBodies?: boolean; indexPage?: boolean },
    searchText?: string | null,
  ): Promise<{ messages: JmapEmailMessage[]; total: number; queryState?: string }> {
    const accountId = this.requirePrimaryAccountId(session);
    const envelope = await this.call(session, MAIL_CAPABILITIES, [
      this.emailQuery(accountId, query),
      [
        "Email/get",
        {
          accountId,
          "#ids": { resultOf: "q1", name: "Email/query", path: "/ids" },
          properties: get.properties,
          ...(get.includeBodies && {
            fetchTextBodyValues: true,
            fetchHTMLBodyValues: true,
            ...(!get.indexPage && { fetchAllBodyValues: true }),
          }),
        },
        "g1",
      ],
    ]);
    assertSuccessfulJmapResponses(envelope, "Load messages");
    const { total, queryState } = this.getMethodResult<{ total?: number; queryState?: string }>(
      envelope,
      "Email/query",
    );
    const { list } = this.getMethodResult<{ list?: JmapEmailMessage[] }>(
      envelope,
      "Email/get",
    );
    const messages = list ?? [];
    return {
      messages: searchText
        ? sortMailMessagesBySearchRelevance(messages, searchText)
        : messages,
      total: total ?? 0,
      ...(get.indexPage && queryState !== undefined && { queryState }),
    };
  }

  protected async queryIndexPage(
    session: JmapSession,
    mailboxId: string,
    options: { limit?: number; position?: number },
    properties: readonly string[],
    includeBodies = false,
  ) {
    const { limit = this.getDefaultMailboxPageSize(), position = 0 } = options;
    if (limit > this.getEmailGetChunkSize() || this.getMaxMethodCalls() < 2) {
      const { ids, total, queryState } = await this.getMailboxMessageIds(session, mailboxId, {
        limit, position, calculateTotal: true,
      });
      const { list } = await this.getEmails<JmapEmailMessage>(session, ids, {
        properties,
        ...(includeBodies && { fetchTextBodyValues: true, fetchHTMLBodyValues: true }),
      });
      return { messages: list, total, queryState };
    }
    return this.queryMessages(
      session,
      { filter: { inMailbox: mailboxId }, limit, position, calculateTotal: true },
      { properties, includeBodies, indexPage: true },
    );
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
    if (threadIds.length === 0) return byThread;
    const { threads, messages } = await this.readThreadRows(session, threadIds);
    const byId = new Map(messages.map((message) => [message.id, message]));
    for (const thread of threads) {
      byThread.set(
        thread.id,
        (thread.emailIds ?? []).flatMap((id) => {
          const message = byId.get(id);
          return message ? [message] : [];
        }),
      );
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

  async saveDraft(session: JmapSession, input: JmapDraft): Promise<string> {
    await this.syncMailServerPolicy(session);

    return saveJmapDraft(input, {
      accountId: this.requirePrimaryAccountId(session),
      policy: this.mailServerPolicy,
      request: (using, calls) => this.call(session, using, calls),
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

      const outgoing = await this.refreshOutgoingBlobs(session, guardedInput);
      const mailAccountId = this.requirePrimaryAccountId(session);
      return sendJmapMessage(outgoing, {
        attempt,
        mailAccountId,
        submissionAccountId: getSubmissionAccountId(session, mailAccountId),
        policy: this.mailServerPolicy,
        request: (using, calls) => this.call(session, using, calls, guardedInput.isCurrent),
        uploadMessage: (wire) =>
          this.uploadMessageWire(session, wire, guardedInput.isCurrent),
        onCleanupError: (error) => {
          this.log.warn("Sent mail cleanup failed", sanitizeContext({ error }));
        },
      });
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

  moveToTrash(
    session: JmapSession,
    messageId: string,
    trashMailboxId: string | null,
  ): Promise<void> {
    return this.bulkMoveToTrash(session, [messageId], trashMailboxId);
  }

  bulkMoveToTrash(
    session: JmapSession,
    messageIds: string[],
    trashMailboxId: string | null,
  ): Promise<void> {
    return trashMailboxId
      ? this.bulkMoveToMailbox(session, messageIds, trashMailboxId)
      : this.bulkDestroyMessages(session, messageIds);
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

  async bulkDestroyMessages(
    session: JmapSession,
    messageIds: string[],
  ): Promise<void> {
    if (!messageIds.length) return;
    const method = buildEmailDestroyMethodCall(
      this.requirePrimaryAccountId(session),
      messageIds,
    );
    await this.applyEmailSet(session, method, "Delete messages");
  }

  async emptyMailbox(session: JmapSession, mailboxId: string): Promise<number> {
    return drainMailboxInBatches({
      listIds: async (limit) =>
        (
          await this.getMailboxMessageIds(session, mailboxId, {
            limit,
            position: 0,
          })
        ).ids,
      apply: (ids) => this.bulkDestroyMessages(session, ids),
    });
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

  async bulkMarkAsRead(
    session: JmapSession,
    messageIds: string[],
  ): Promise<void> {
    if (!messageIds.length) return;
    const method = buildEmailMarkReadMethodCall(
      this.requirePrimaryAccountId(session),
      messageIds,
    );
    await this.applyEmailSet(session, method, "Mark as read");
  }

  bulkMarkAsUnread(session: JmapSession, messageIds: string[]): Promise<void> {
    return this.setKeywords(session, messageIds, "$seen", false);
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
    return this.setKeywords(session, [messageId], keyword, enabled);
  }

  async bulkSetKeyword(
    session: JmapSession,
    messageIds: string[],
    keyword: string,
    enabled: boolean,
  ): Promise<void> {
    const core = session.capabilities?.["urn:ietf:params:jmap:core"];
    const limit = core && typeof core === "object" && "maxObjectsInSet" in core
      ? core.maxObjectsInSet
      : undefined;
    const size = typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
      ? limit
      : this.getEmailGetChunkSize();
    // A failed mutation refreshes the mailbox, so every outstanding write must finish first.
    const writes = await Promise.allSettled(
      chunkArray(messageIds, size).map((ids) => this.setKeywords(session, ids, keyword, enabled)),
    );
    for (const write of writes) {
      if (write.status === "rejected") throw write.reason;
    }
  }

  private async setKeywords(
    session: JmapSession,
    messageIds: string[],
    keyword: string,
    enabled: boolean,
  ): Promise<void> {
    if (!messageIds.length) return;
    const accountId = this.requirePrimaryAccountId(session);
    const patch = { [`keywords/${keyword}`]: enabled ? true : null };
    const update = Object.fromEntries(messageIds.map((id) => [id, patch]));
    await this.applyEmailSet(
      session,
      ["Email/set", { accountId, update }, "c1"],
      "Update message keywords",
    );
  }
}
