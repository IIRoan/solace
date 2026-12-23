export { HttpClient } from "./http-client";
export { createAuthKeyFetch } from "./auth-key-fetch";
export { changePasswordWithEnvelope } from "./password-change";
export {
  RECOVERY_KEY_TYPO_MESSAGE,
  createRecoveryKit,
  recoverAccount,
  recoveryPost,
} from "./account-recovery";
export type { RecoveryPost } from "./account-recovery";
export type { PasswordEnvelopeRequest } from "./password-change";
export { createMailAccessTokenManager } from "./mail-access-token";
export type { MailAccessToken } from "./mail-access-token";
export type {
  ApiResponse,
  HttpClientConfig,
  RequestOptions,
} from "./http-client";

export { AccountApiService } from "./account-api-service";
export { E2eeApiService } from "./e2ee-api-service";
export type {
  E2eeBootstrapResponse,
  E2eeDeviceRecord,
  E2eePasswordRecord,
} from "./e2ee-api-service";

export { CalendarApiService } from "./calendar-api-service";
export {
  persistRecurringEventDelete,
  persistRecurringEventEdit,
} from "./recurring-event-persistence";
export type {
  DeleteRecurringEventInput,
  EditRecurringEventInput,
} from "./recurring-event-persistence";
export { loadEventSearchCorpus } from "./event-search-corpus";
export { loadCalendarIcsExport } from "./calendar-ics-export";
export { upgradeStoredEncryption } from "./encryption-upgrade";
export {
  loadMailInvitationEvent,
  respondToMailInvitation,
} from "./mail-invitation-response";
export type {
  MailInvitationResponse,
  MailInvitationResponseInput,
} from "./mail-invitation-response";
export { readRecentContacts, writeRecentContacts } from "./recent-contacts";
export { createSolaceProfileLookupBatcher } from "./solace-profile-lookup";

export { InviteApiService } from "./invite-api-service";
export type {
  InviteRecord,
  ValidateInviteTokenResponse,
  ClaimInviteResponse,
} from "./invite-api-service";

export { NoopE2eeProvider } from "@workspace/e2ee";
export type { E2eeProvider } from "@workspace/e2ee";

export { MailApiService } from "./mail-api-service";
export {
  MailTrustApiService,
  MailTrustClient,
  createMailTrustAnchor,
  resealMailTrustHistory,
  resolveMailTrustRecipient,
  reviewMailTrustSender,
} from "./mail-trust";
export type {
  MailTrustClientOptions,
  MailTrustResponse,
  PutMailTrustRequest,
} from "./mail-trust";
export { checkOlderKeyUse } from "./older-key-use";
export { cancelMailMessageReads } from "./mail-query-coordination";
