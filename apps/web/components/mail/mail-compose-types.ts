import type { MailQuoteSource } from "@workspace/calendar-core";
import type { JmapEmailMessage } from "@/lib/mail/types";

export type ComposeMode = "new" | "reply" | "forward" | "draft";

export type MailReplyContext = {
  threadId: string | null;
  inReplyTo?: string[];
  references?: string[];
  /** Message being replied to; drives the SimpleLogin reply hints. */
  sourceMessage?: JmapEmailMessage;
  /** The From a reopened draft was saved with, which this account may no longer send from. */
  draftFrom?: string | null;
  /** The mail being answered came in at a masked address, which a saved draft keeps so it can warn again. */
  answersMasked?: boolean;
};

export type ComposeDraft = {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  htmlBody: string;
  /** This message is written as plain text; it starts from the compose setting and switches per message. */
  plainTextMode: boolean;
  attachments: File[];
  replyContext: MailReplyContext | null;
  identityId: string | null;
  draftId: string | null;
  composeMode: ComposeMode;
  signatureChoice?: string | null;
};

export type DraftSaveStatus = "idle" | "saving" | "saved" | "error";

export type MailComposeBridge = {
  getDraft: () => ComposeDraft;
  getComposeSessionId: () => string;
  resetDraft: () => void;
  clearCompose: () => void;
  openNewCompose: () => void;
  seedReply: (
    message: JmapEmailMessage,
    decrypted: MailQuoteSource | null,
    mode?: "reply" | "reply-all",
  ) => void;
  seedForward: (message: JmapEmailMessage, decrypted: MailQuoteSource | null) => void;
  seedNewMessage: (recipient: { email: string; name?: string | null }) => void;
  /** Reopens compose from the snapshot taken before an undone send; `draftId` is its sealed copy in Drafts. */
  restoreDraft: (draft: ComposeDraft, draftId: string | null) => void;
  seedDraft: (
    message: JmapEmailMessage,
    overrides?: {
      plaintext?: string | null;
      html?: string | null;
    },
  ) => void;
  openDraftEditor: (
    message: JmapEmailMessage,
    overrides?: {
      plaintext?: string | null;
      html?: string | null;
    },
  ) => void;
  isComposeDirty: () => boolean;
  /** True once the user typed beyond the seeded signature/quote; empty composes never become drafts. */
  hasUserContent: () => boolean;
  acknowledgeSavedDraft: (saved: ComposeDraft) => void;
  getDraftIdRef: () => string | null;
  setDraftId: (id: string | null) => void;
  setDraftSaveStatus: (status: DraftSaveStatus) => void;
  bumpComposeSessionId: () => void;
};
