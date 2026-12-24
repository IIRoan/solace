import type { MailtoDraft, ReplyContext } from "@workspace/calendar-core";
import type { PendingComposeAttachment } from "./compose-attachments";
import type { ComposeFields } from "./compose-form";

export type ComposeMode = "reply" | "reply-all" | "forward" | "draft";

/** A sent form held in memory, to reopen compose after an undone or failed send. */
export interface ComposeRestore {
  /** Null when only the draft still has the text, which the request then names. */
  fields: ComposeFields | null;
  attachments: PendingComposeAttachment[];
  /** The copy in Drafts this message replaces. */
  draftId: string | null;
  /** That copy holds these exact fields, so nothing is stored again until they change. */
  draftSaved?: boolean;
  /** The conversation it answers, kept because the source may be a draft that is gone by now. */
  replyContext: ReplyContext | null;
  identityId?: string | null;
  sendAt?: string | null;
  /** The message answers mail from a masked address, which its copy in memory can't show by itself. */
  answersMasked?: boolean;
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
