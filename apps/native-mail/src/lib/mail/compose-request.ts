import type { MailtoDraft } from "@workspace/calendar-core";
import type { PendingComposeAttachment } from "./compose-attachments";
import type { ComposeFields } from "./compose-form";

export type ComposeMode = "reply" | "reply-all" | "forward" | "draft";

export type ReplyHeaders = { inReplyTo?: string[]; references?: string[] };

/** A sent form held in memory, to reopen compose after an undone or failed send. */
export interface ComposeRestore {
  fields: ComposeFields;
  attachments: PendingComposeAttachment[];
  /** The copy in Drafts this message replaces. */
  draftId: string | null;
  /** That copy holds these exact fields, so nothing is stored again until they change. */
  draftSaved?: boolean;
  identityId?: string | null;
  sendAt?: string | null;
  /** The conversation a reply belongs to, kept with it because the original may not be there to read again. */
  replyHeaders?: ReplyHeaders | null;
  /** A failed send keeps its scope, so sending again confirms a message the server may already have. */
  sendScope?: string;
  error?: string;
}

/** What the compose drawer opens with; an empty request starts a blank message. */
export interface ComposeRequest {
  mode?: ComposeMode;
  messageId?: string;
  to?: string;
  toName?: string;
  mailto?: MailtoDraft;
  restore?: ComposeRestore;
}
