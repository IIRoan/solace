import {
  JmapMailClient,
  type JmapEnvelope,
  type JmapFetcher,
} from "@workspace/calendar-client/jmap-mail-client";
import type {
  JmapEmailMessage,
  JmapEmailPlacement,
  JmapSession,
} from "./types";
import { disableAppendEncryption } from "./mail-api";
import {
  normalizeJmapSession,
  type JmapMethodCallLike as JmapMethodCall,
  assertMailSendCurrent,
  JmapHttpStatusError,
  type JmapAttachmentInput,
  resolveMailboxMessagesPageSize,
  buildEmailRestoreMailboxesMethodCall,
  type MailMailboxRestore,
  parseJmapBlobUploadResponse,
  AUTH_RESULTS_JMAP_PROPERTY,
  SYSTEM_SENDER_JMAP_PROPERTY,
  LIST_UNSUBSCRIBE_POST_JMAP_PROPERTY,
  SIMPLELOGIN_JMAP_PROPERTIES,
  SENDER_LOGO_JMAP_PROPERTIES,
  type MailboxNameCipher,
} from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { trimTrailingSlashes } from "@workspace/runtime";
import { getMailboxNameCipher } from "./mailbox-name-cipher";

export { getPrimaryMailAccountId, normalizeJmapSession } from "@workspace/calendar-core";

const log = createLogger("native-mail-jmap");

function isJmapSession(value: unknown): value is JmapSession {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.apiUrl === "string" &&
    typeof record.accounts === "object" &&
    record.accounts !== null &&
    typeof record.primaryAccounts === "object" &&
    record.primaryAccounts !== null
  );
}

function isJmapEnvelope(value: unknown): value is JmapEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const { methodResponses } = value as { methodResponses?: unknown };
  return methodResponses === undefined || Array.isArray(methodResponses);
}

type JmapClientBearerAuthInput = {
  baseUrl: string;
  accessToken?: string;
  getAccessToken?: (() => Promise<string> | string) | undefined;
  fetcher?: JmapFetcher;
  getMailboxNameCipher?: () => Promise<MailboxNameCipher | null>;
};

function defaultFetcher(input: string, init?: RequestInit): Promise<Response> {
  // repo-rules-allow client-api-boundary: JMAP protocol transport to the mail server, not a Solace API route.
  return globalThis.fetch(input, init);
}

const EMAIL_LIST_GET_PROPERTIES = [
  "id",
  "threadId",
  "mailboxIds",
  "keywords",
  "receivedAt",
  "from",
  "to",
  "subject",
  "preview",
  "hasAttachment",
] as const;

const EMAIL_GET_PROPERTIES = [
  "id",
  "blobId",
  "threadId",
  "messageId",
  "inReplyTo",
  "references",
  "mailboxIds",
  "from",
  "to",
  "cc",
  "bcc",
  "subject",
  "receivedAt",
  "keywords",
  "size",
  "bodyStructure",
  "bodyValues",
  "textBody",
  "htmlBody",
  "attachments",
] as const;

const EMAIL_DETAIL_GET_PROPERTIES = [
  ...EMAIL_GET_PROPERTIES,
  ...SIMPLELOGIN_JMAP_PROPERTIES,
  LIST_UNSUBSCRIBE_POST_JMAP_PROPERTY,
  AUTH_RESULTS_JMAP_PROPERTY,
  SYSTEM_SENDER_JMAP_PROPERTY,
] as const;

/** Mailbox rows and thread grouping: metadata only, so the server never reads message blobs for them. */
const EMAIL_ROW_GET_PROPERTIES = [
  ...EMAIL_GET_PROPERTIES.filter((property) => property !== "bodyValues"),
  "preview",
  ...SENDER_LOGO_JMAP_PROPERTIES,
] as const;

type EmailGetView = "detail" | "row";

export class StalwartJmapClient extends JmapMailClient {
  constructor({
    baseUrl,
    fetcher = defaultFetcher,
    getMailboxNameCipher: mailboxNameCipher = getMailboxNameCipher,
    ...auth
  }: JmapClientBearerAuthInput) {
    super(
      {
        ...auth,
        baseUrl: trimTrailingSlashes(baseUrl),
        fetcher,
        getMailboxNameCipher: mailboxNameCipher,
      },
      log,
    );
  }

  protected callMailboxNameMigration(
    session: JmapSession,
    methodCalls: JmapMethodCall[],
    isCurrent: () => boolean,
  ) {
    return this.call(
      session,
      ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
      methodCalls,
      isCurrent,
    );
  }

  protected getDefaultMailboxPageSize(): number {
    return this.mailServerPolicy
      ? resolveMailboxMessagesPageSize(this.mailServerPolicy, 30)
      : 20;
  }

  protected disableAppendEncryptionOnServer(): Promise<unknown> {
    return disableAppendEncryption();
  }

  async discoverSession(): Promise<JmapSession> {
    const sessionPayload = await this.readSessionResource(
      await this.requestSessionResource(),
    );
    if (!isJmapSession(sessionPayload)) {
      throw new Error("Mail server returned an invalid JMAP session.");
    }

    return normalizeJmapSession(sessionPayload, this.baseUrl);
  }

  async uploadBlob(
    session: JmapSession,
    bytes: Uint8Array,
    contentType: string,
    isCurrent?: () => boolean,
  ): Promise<JmapAttachmentInput> {
    assertMailSendCurrent({ isCurrent });
    const url = this.blobUploadUrl(session);
    const authorization = await this.getAuthorizationHeader();
    assertMailSendCurrent({ isCurrent });
    const response = await this.fetcher(url, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": contentType || "application/octet-stream",
      },
      // Our bytes never sit on a SharedArrayBuffer, and expo/fetch reads the view in place instead of copying it.
      body: bytes as Uint8Array<ArrayBuffer>,
    });
    assertMailSendCurrent({ isCurrent });
    if (!response.ok) {
      throw new Error(`Blob upload failed with status ${response.status}.`);
    }
    const json: unknown = await response.json();
    assertMailSendCurrent({ isCurrent });
    const parsed = parseJmapBlobUploadResponse(
      json,
      bytes.byteLength,
      "Blob upload",
    );
    return {
      blobId: parsed.blobId,
      name: "attachment",
      type: parsed.type || contentType || "application/octet-stream",
      size: parsed.size,
    };
  }

  protected readonly emailViews = {
    row: { properties: EMAIL_ROW_GET_PROPERTIES },
    search: { properties: [...EMAIL_GET_PROPERTIES, ...SENDER_LOGO_JMAP_PROPERTIES], bodies: "all" },
    index: { properties: EMAIL_LIST_GET_PROPERTIES },
    detail: { properties: EMAIL_DETAIL_GET_PROPERTIES, bodies: "all" },
  } as const;

  async getMessagesByIds(
    session: JmapSession,
    ids: string[],
    options: { view?: EmailGetView } = {},
  ): Promise<JmapEmailMessage[]> {
    return this.readMessages(session, ids, options.view ?? "detail");
  }

  /** Only the fields other devices change when they move, delete, read or flag mail. */
  getEmailPlacements(
    session: JmapSession,
    ids: string[],
  ): Promise<{ list: JmapEmailPlacement[]; notFound: string[] }> {
    return this.getEmails<JmapEmailPlacement>(session, ids, {
      properties: ["id", "mailboxIds", "keywords"],
    });
  }

  async getEmailState(session: JmapSession): Promise<string> {
    const accountId = this.requirePrimaryAccountId(session);
    const envelope = await this.call(
      session,
      ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
      [["Email/get", { accountId, ids: [], properties: ["id"] }, "c1"]],
    );
    const result = this.getMethodResult<{ state?: string }>(
      envelope,
      "Email/get",
    );
    if (!result.state) {
      throw new Error("JMAP Email/get did not return a state.");
    }
    return result.state;
  }

  protected uploadMessageWire(
    session: JmapSession,
    wire: string,
    isCurrent: () => boolean,
  ): Promise<JmapAttachmentInput> {
    return this.uploadBlob(
      session,
      new TextEncoder().encode(wire),
      "message/rfc822",
      isCurrent,
    );
  }

  deleteMessage(session: JmapSession, messageId: string): Promise<void> {
    return this.bulkDestroyMessages(session, [messageId]);
  }

  /** Undo for a move: restores each message's previous mailbox membership. */
  async restoreMessageMailboxes(
    session: JmapSession,
    restores: MailMailboxRestore[],
  ): Promise<void> {
    if (restores.length === 0) return;
    const accountId = this.requirePrimaryAccountId(session);
    await this.applyEmailSet(session, buildEmailRestoreMailboxesMethodCall(accountId, restores), "Restore messages");
  }

  async downloadBlob(
    session: JmapSession,
    blobId: string,
    name: string,
    type: string,
  ): Promise<Uint8Array> {
    const { url, authHeader } = await this.getBlobDownloadInfo(
      session,
      blobId,
      name,
      type,
    );
    const response = await this.fetcher(url, {
      headers: { Authorization: authHeader },
    });
    if (!response.ok) {
      throw new Error(`Blob download failed with status ${response.status}.`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  private async getBlobDownloadInfo(
    session: JmapSession,
    blobId: string,
    name: string,
    type: string,
  ): Promise<{ url: string; authHeader: string }> {
    const url = this.blobDownloadUrl(session, blobId, name, type);
    const authHeader = await this.getAuthorizationHeader();
    return { url, authHeader };
  }

  async getBlobAsText(session: JmapSession, blobId: string): Promise<string> {
    const url = this.blobDownloadUrl(session, blobId, "encrypted.asc", "application/octet-stream");
    const authorization = await this.getAuthorizationHeader();
    const response = await this.fetcher(url, {
      headers: { Authorization: authorization },
    });
    if (!response.ok) {
      throw new Error(`Blob download failed with status ${response.status}.`);
    }
    return response.text();
  }

  protected async executeCall(
    session: JmapSession,
    capabilities: string[],
    methodCalls: JmapMethodCall[],
    isCurrent?: () => boolean,
  ): Promise<JmapEnvelope> {
    const response = await this.postJmapRequest(session, capabilities, methodCalls, isCurrent);

    assertMailSendCurrent({ isCurrent });
    if (!response.ok) {
      let responseBody = "";
      try {
        responseBody = await response.text();
      } catch {
        responseBody = "";
      }

      const detail = responseBody ? ` — ${responseBody.slice(0, 500)}` : "";
      throw new JmapHttpStatusError(
        response.status, `JMAP request failed with status ${response.status}${detail}.`,
      );
    }

    const envelopePayload: unknown = await response.json();
    if (!isJmapEnvelope(envelopePayload)) {
      throw new Error("JMAP response envelope was not an object.");
    }

    return envelopePayload;
  }
}
