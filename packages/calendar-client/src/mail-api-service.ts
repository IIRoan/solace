import type { Schema } from "@workspace/api-contracts";
import {
  pinSolaceMailDomain,
  solaceMailboxAddress,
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
  source: z.literal("internal"),
  trust: z.literal("verified"),
});

const maskedAddressSchema = z.object({
  id: z.string(),
  email: z.string(),
  enabled: z.boolean(),
  encryptedDetails: z.string().nullable(),
  expiresAt: z.string().nullable(),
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
      await this.client.get("/api/mail/config"),
    );
    return {
      ...config,
      defaultDomain: pinSolaceMailDomain(
        config.defaultDomain,
        this.client.baseURL,
      ),
    };
  }

  async getAccountStatus(): Promise<Schema<"MailAccountStatus">> {
    return parse(
      mailAccountStatusSchema,
      await this.client.get("/api/mail/account"),
    );
  }

  async bootstrapAccountMailbox(
    request: MailBootstrapRequest,
  ): Promise<Schema<"MailSignup">> {
    return parse(
      mailSignupSchema,
      await this.client.post("/api/mail/account/bootstrap", {
        body: request,
        ...SLOW,
      }),
    );
  }

  async getAccountVaultBackup(options?: {
    isCurrent?: () => boolean;
  }): Promise<Schema<"MailVaultBackup">> {
    return parse(
      mailVaultBackupSchema,
      await this.client.get("/api/mail/account/vault-backup", options),
    );
  }

  /** Replaces the vault only while it still holds `expectedEncryptedVaultB64`; a stale one answers 409. */
  async upsertAccountVaultBackup(
    request: Schema<"MailVaultBackupRequest">,
  ): Promise<Schema<"MailVaultBackup">> {
    return parse(
      mailVaultBackupSchema,
      await this.client.put("/api/mail/account/vault-backup", {
        body: request,
        ...ONCE,
      }),
    );
  }

  /** The directory lists mailboxes, so a plus address looks up the mailbox it delivers to. */
  async getRecipientKey(address: string): Promise<Schema<"MailDirectoryKey">> {
    const email = solaceMailboxAddress(address);
    return parse(
      mailDirectoryKeySchema,
      await this.client.get("/api/mail/keys/{email}", { path: { email } }),
    );
  }

  /** Turns off Stalwart's encrypt-on-append under the key-rotation lock, keeping the mailbox's current key. */
  async disableAppendEncryption(): Promise<Schema<"SuccessMessage">> {
    return parse(
      successMessageSchema,
      await this.client.post(
        "/api/mail/account/append-encryption/disable",
        SLOW,
      ),
    );
  }

  /** Newest first. */
  async getMaskedAddresses(): Promise<Schema<"MailMaskedAddress">[]> {
    const answer = await this.client.get("/api/mail/masked-addresses");
    return parse(z.object({ addresses: z.array(maskedAddressSchema) }), answer)
      .addresses;
  }

  /** `isCurrent` keeps text sealed for one account out of the next one's. */
  async createMaskedAddress(
    request: Schema<"CreateMailMaskedAddressRequest">,
    isCurrent?: () => boolean,
  ): Promise<Schema<"MailMaskedAddress">> {
    return parse(
      maskedAddressSchema,
      await this.client.post("/api/mail/masked-addresses", {
        body: request,
        isCurrent,
        ...SLOW,
      }),
    );
  }

  async updateMaskedAddress(
    id: string,
    change: Schema<"UpdateMailMaskedAddressRequest">,
    isCurrent?: () => boolean,
  ): Promise<void> {
    parse(
      maskedAddressSchema,
      await this.client.put("/api/mail/masked-addresses/{id}", {
        path: { id },
        body: change,
        isCurrent,
        ...SLOW,
      }),
    );
  }

  async deleteMaskedAddress(id: string): Promise<void> {
    parse(
      successMessageSchema,
      await this.client.delete("/api/mail/masked-addresses/{id}", {
        path: { id },
        ...SLOW,
      }),
    );
  }

  /** Stalwart's changes since the stored state; records are JMAP objects the caller validates. */
  async syncAccount(accountId: string): Promise<Schema<"MailSyncResult">> {
    return parse(
      mailSyncResultSchema,
      await this.client.get("/api/mail/sync", {
        query: { accountId },
        ...SLOW,
      }),
    );
  }
}
