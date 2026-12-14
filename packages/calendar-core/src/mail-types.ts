import type { Schema } from "@workspace/api-contracts";

/** plain renders on-device; the encrypted states need the secure client to decrypt. */
export type MessageEncryptionState =
  | "plain"
  | "inline_pgp"
  | "pgp_mime"
  | "internal_e2ee"
  | "unknown_encrypted";

export type MailVaultKdfParams = Schema<"MailVaultKdfParams">;
export type MailBootstrapRequest = Schema<"MailBootstrapRequest"> & { wrapAlgorithm: string };

export type MailOAuthConfig = {
  mailTokenEndpoint: string;
};

export type { MailServerPolicyConfig } from "./mail-server-policy";

export type MailServerLimitsConfig = import("./mail-server-policy").MailServerPolicyConfig;

export type MailDemoConfig = {
  defaultDomain: string;
  discoveryBaseUrl: string;
  signupEnabled: boolean;
  oauth: MailOAuthConfig;
  serverLimits?: MailServerLimitsConfig | null;
};

export type MailAccountStatus = {
  email: string;
  displayName: string | null;
  provisioned: boolean;
  /** Whether the backend has approved this account for a mailbox. */
  mailboxApproved?: boolean;
  /** The directory key's fingerprint; a vault holding another key finishes its rotation. */
  fingerprint?: string;
};

export type MailSignup = {
  email: string;
  displayName: string | null;
  stalwartAccountId: string;
  stalwartPublicKeyId: string;
  fingerprint: string;
  encryptionAtRestEnabled: boolean;
};

export type MailVaultBackup = {
  email: string;
  vaultVersion: number;
  encryptedVaultB64: string;
  kdf: string;
  kdfParams: MailVaultKdfParams;
  /** Vault passphrase sealed to the user's E2EE account key; the server always returns it, and a vault without it cannot be opened. */
  wrappedSecret?: string | null;
  wrapAlgorithm?: string | null;
};
