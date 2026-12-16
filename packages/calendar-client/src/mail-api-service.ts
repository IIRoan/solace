import type { Schema } from "@workspace/api-contracts";
import {
  pinSolaceMailDomain,
  type MailBootstrapRequest,
  type MailDemoConfig,
} from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import type { HttpClient, RequestOptions } from "./http-client";

// A write may already be applied when its answer is lost, so it is never repeated.
const ONCE: RequestOptions = { retries: 0 };
// Provisioning, key changes and sync wait on Stalwart or the provisioning lock.
const SLOW: RequestOptions = { ...ONCE, timeout: 60_000 };

// The API omits unset limits and the contract also allows null; policy code reads both as unset.
const optionalLimit = z
  .number()
  .nullish()
  .transform((limit) => limit ?? undefined);

const mailConfigSchema = z.object({
  defaultDomain: z.string(),
  discoveryBaseUrl: z.string(),
  signupEnabled: z.boolean(),
  oauth: z.object({ mailTokenEndpoint: z.string() }),
  serverLimits: z
    .object({
      maxAttachmentSizeBytes: z.number().nullable(),
      maxMessageSizeBytes: z.number().nullable(),
      maxBlobUploadBytes: optionalLimit,
      maxMailboxDepth: optionalLimit,
      maxMailboxNameLength: optionalLimit,
      maxMailboxes: optionalLimit,
      maxIdentities: optionalLimit,
      defaultFolders: z
        .array(
          z.object({
            role: z.string(),
            name: z.string(),
            create: z.boolean(),
            subscribe: z.boolean(),
          }),
        )
        .nullish(),
      getMaxResults: optionalLimit,
      queryMaxResults: optionalLimit,
      maxMethodCalls: optionalLimit,
      maxConcurrentUploads: optionalLimit,
      maxRequestSizeBytes: optionalLimit,
      uploadTtlMs: optionalLimit,
    })
    .nullable(),
});

const mailAccountStatusSchema = z.object({
  email: z.string(),
  displayName: z.string().nullable(),
  provisioned: z.boolean(),
  mailboxApproved: z.boolean(),
  fingerprint: z.string().nullish(),
});

const mailSignupSchema = z.object({
  email: z.string(),
  displayName: z.string().nullable(),
  stalwartAccountId: z.string(),
  stalwartPublicKeyId: z.string(),
  fingerprint: z.string(),
  encryptionAtRestEnabled: z.boolean(),
});

const mailVaultBackupSchema = z.object({
  email: z.string(),
  vaultVersion: z.number(),
  encryptedVaultB64: z.string(),
  kdf: z.string(),
  kdfParams: z.object({
    saltB64: z.string(),
    memoryKiB: z.number(),
    iterations: z.number(),
    parallelism: z.number(),
  }),
  wrappedSecret: z.string(),
  wrapAlgorithm: z.string().nullable(),
});

const mailDirectoryKeySchema = z.object({
  email: z.string(),
  publicKeyArmored: z.string(),
  fingerprint: z.string(),
  source: z.string(),
  trust: z.string(),
});

const successMessageSchema = z.object({
  success: z.boolean(),
  message: z.string(),
});

const mailSyncCollectionSchema = z.object({
  oldState: z.string().nullable(),
  newState: z.string(),
  created: z.array(z.string()),
  updated: z.array(z.string()),
  destroyed: z.array(z.string()),
  records: z.array(z.unknown()),
});

const mailSyncResultSchema = z.object({
  accountId: z.string(),
  initialized: z.boolean(),
  changedTypes: z.array(z.string()),
  email: mailSyncCollectionSchema,
  mailbox: mailSyncCollectionSchema,
  thread: mailSyncCollectionSchema,
  calendarImport: z.object({
    messagesScanned: z.number(),
    icsPartsFound: z.number(),
    eventsCreated: z.number(),
    eventsUpdated: z.number(),
    eventsDeleted: z.number(),
    errors: z.array(z.string()),
  }),
});

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new Error("The mail service sent an answer Solace could not read.");
  return parsed.data;
}

/** The Solace mail REST endpoints, over the platform's `HttpClient`. */
export class MailApiService {
  constructor(private readonly client: HttpClient) {}

  /** The mail config, whose domain must be the one this build pins for its API. */
  async getConfig(): Promise<MailDemoConfig> {
    const config = parse(
      mailConfigSchema,
      await this.client.get<unknown>("/api/mail/config"),
    );
    return {
      ...config,
      defaultDomain: pinSolaceMailDomain(
        config.defaultDomain,
        this.client.baseURL,
      ),
    };
  }

  async getAccountStatus() {
    return parse(
      mailAccountStatusSchema,
      await this.client.get<unknown>("/api/mail/account"),
    ) as Schema<"MailAccountStatus">;
  }

  async bootstrapAccountMailbox(request: MailBootstrapRequest) {
    return parse(
      mailSignupSchema,
      await this.client.post<unknown>(
        "/api/mail/account/bootstrap",
        request,
        SLOW,
      ),
    ) as Schema<"MailSignup">;
  }

  async getAccountVaultBackup(options?: { isCurrent?: () => boolean }) {
    return parse(
      mailVaultBackupSchema,
      await this.client.get<unknown>("/api/mail/account/vault-backup", options),
    ) as Schema<"MailVaultBackup">;
  }

  /** Replaces the vault only while it still holds `expectedEncryptedVaultB64`; a stale one answers 409. */
  async upsertAccountVaultBackup(request: Schema<"MailVaultBackupRequest">) {
    return parse(
      mailVaultBackupSchema,
      await this.client.put<unknown>(
        "/api/mail/account/vault-backup",
        request,
        ONCE,
      ),
    ) as Schema<"MailVaultBackup">;
  }

  async getRecipientKey(email: string) {
    return parse(
      mailDirectoryKeySchema,
      await this.client.get<unknown>(
        `/api/mail/keys/${encodeURIComponent(email)}`,
      ),
    ) as Schema<"MailDirectoryKey">;
  }

  /** Turns off Stalwart's encrypt-on-append under the key-rotation lock, keeping the mailbox's current key. */
  async disableAppendEncryption() {
    return parse(
      successMessageSchema,
      await this.client.post<unknown>(
        "/api/mail/account/append-encryption/disable",
        undefined,
        SLOW,
      ),
    ) as Schema<"SuccessMessage">;
  }

  async rotateMailKey(
    request: Schema<"MailKeyRotationRequest">,
    options?: { isCurrent?: () => boolean },
  ) {
    return parse(
      mailSignupSchema,
      await this.client.post<unknown>("/api/mail/account/key-rotation", request, {
        ...SLOW,
        ...options,
      }),
    ) as Schema<"MailSignup">;
  }

  /** Stalwart's changes since the stored state; records are JMAP objects the caller validates. */
  async syncAccount(accountId: string) {
    return parse(
      mailSyncResultSchema,
      await this.client.get<unknown>(
        `/api/mail/sync?accountId=${encodeURIComponent(accountId)}`,
        SLOW,
      ),
    ) as Schema<"MailSyncResult">;
  }
}
