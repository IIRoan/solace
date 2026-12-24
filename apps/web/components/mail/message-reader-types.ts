import type {
  MailServerLimits,
  MailSenderKeyTrustState,
  MailReadState,
  SimpleLoginActionMode,
  TimeFormat,
} from "@workspace/calendar-core";
import type {
  JmapEmailMessage,
  JmapIdentity,
  JmapMailbox,
  LabelDef,
  MailAttachment,
  MailSignatureVerificationState,
} from "@/lib/mail/types";

export interface MessageReaderLoadingState {
  messageBody?: boolean;
  decrypting?: boolean;
  /** The conversation just opened and its thread, body or previews are still on their way. */
  conversation?: boolean;
}

export interface MessageReaderNavigationState {
  hasPrev?: boolean;
  hasNext?: boolean;
}

export interface MessageReaderProps {
  message: JmapEmailMessage | null;
  selectedMessageId?: string | null;
  conversationMessages?: JmapEmailMessage[];
  conversationPreviews?: Record<string, string>;
  conversationAttachments?: Record<string, MailAttachment[]>;
  loading?: MessageReaderLoadingState;
  /** Set only while the body failed to load. */
  onRetryBody?: () => void;
  onSelectConversationMessage?: (id: string) => void;
  plaintext: string | null;
  decryptedHtml: string | null;
  attachments?: MailAttachment[];
  signatureVerificationState: MailSignatureVerificationState;
  senderKeyTrustState?: MailSenderKeyTrustState;
  onReviewSigner?: () => Promise<boolean>;
  decryptError: string | null;
  readState?: MailReadState;
  accountEncryptedAtRest: boolean;
  isBusy: boolean;
  mailboxes: JmapMailbox[];
  currentMailboxId: string | null;
  labels?: LabelDef[];
  onReply: () => void;
  onReplyAll?: () => void;
  onForward: () => void;
  onDelete: () => void;
  onMove: (targetMailboxId: string) => void;
  onMarkAsUnread: () => void;
  onToggleFlagged?: () => void;
  onSetLabel?: (labelId: string, assigned: boolean) => void;
  onSimpleLoginAction?: (message: JmapEmailMessage, mode?: SimpleLoginActionMode) => void;
  onUnsubscribe?: (message: JmapEmailMessage) => void;
  onCreateLabel?: (name: string, color: string) => Promise<LabelDef | null>;
  onUpdateLabel?: (
    labelId: string,
    updates: { name: string; color: string },
  ) => Promise<void> | void;
  onDeleteLabel?: (labelId: string) => void;
  timeFormat: TimeFormat;
  timezone?: string;
  /** Searches the list for mail from this address. */
  onSearchAddress?: (email: string) => void;
  onClose?: () => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  navigation?: MessageReaderNavigationState;
  onArchive?: () => void;
  onSendReply?: (text: string, files: File[]) => Promise<void | boolean>;
  onLoadAttachmentPreview?: (attachment: MailAttachment) => Promise<
    | {
        kind: "image" | "pdf";
        url: string;
        type: string;
      }
    | {
        kind: "text";
        text: string;
        type: string;
      }
    | null
  >;
  onPreviewAttachment?: (attachment: MailAttachment) => void;
  onDownloadAttachment?: (attachment: MailAttachment) => void;
  onUntrash?: () => void;
  onReportSpam?: () => void;
  /** Opens blocking or allowing for a message's sender; undefined for the user's own mail. */
  senderListActionFor?: (message: JmapEmailMessage) => (() => void) | undefined;
  onNotSpam?: () => void;
  onConversationMessageDelete?: (id: string) => void;
  onConversationMessageMarkUnread?: (id: string) => void;
  onConversationMessageMove?: (id: string, mailboxId: string) => void;
  accountEmail?: string;
  accountName?: string | null;
  identities?: JmapIdentity[];
  mailServerLimits?: MailServerLimits;
}
