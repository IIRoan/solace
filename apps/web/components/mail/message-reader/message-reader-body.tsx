"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import {
  Ellipsis,
  Image as ImageIcon,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { limitTextLinks, splitTextLinks } from "@workspace/calendar-core";
import {
  addTrustedSender,
} from "@/lib/mail/mail-display-settings";
import { takeMailLinkClick } from "@/lib/mail/mail-link-handoff";
import { EventReminderSection } from "./event-reminder-section";
import {
  EventReminderMessageBody,
  EventReminderMessageBodyLoading,
} from "@/components/mail/event-reminder-message-body";
import { fadeInMailReaderContent } from "@/components/mail/mail-app/mail-reader-transition";
import { LoadError } from "@/components/load-error";
import { MessageBodyPending } from "@/components/mail/message-body-pending";
import { HtmlEmailRenderer } from "./html-email-renderer";
import { MailLinkDialog, type MailLinkDialogState } from "./mail-link-dialog";
import { MailPage } from "./mail-page";
import { MessageReaderCalendarCards } from "./message-reader-calendar-cards";
import { MessageReaderSimpleLoginSection } from "./message-reader-simplelogin";
import { MessageReaderTrackerLine } from "./message-reader-trackers";
import { useMailLinkRewriter } from "./use-mail-link-rewriter";
import type {
  MessageReaderController,
  MessageReaderViewModel,
} from "@/components/mail/use-message-reader-controller";
import { cn } from "@workspace/ui/lib/utils";
import {
  mailBodySurfaceClassName,
  PLAINTEXT_COLLAPSE_THRESHOLD,
  READER_BLOCK_CLASS,
  READER_BLOCK_PADDING_CLASS,
} from "./constants";

const PROMPT_BUTTON_CLASS =
  "inline-flex h-8 cursor-pointer items-center gap-2 rounded-[10px] px-3 text-[13.5px] font-medium text-foreground transition-colors hover:bg-foreground/[0.08] pointer-coarse:h-11";

function QuoteToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <div className="px-2.5 pb-3">
      <button
        type="button"
        aria-expanded={shown}
        onClick={onToggle}
        className="flex h-8 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground pointer-coarse:h-11"
      >
        <Ellipsis aria-hidden className="size-4" />
        {shown ? "Hide quoted text" : "Show quoted text"}
      </button>
    </div>
  );
}

function RemoteContentPrompt({
  canLoadOnce,
  trustEmail,
  onAllow,
}: {
  canLoadOnce: boolean;
  trustEmail: string | null | undefined;
  onAllow: () => void;
}) {
  return (
    <div
      className={cn(
        READER_BLOCK_CLASS,
        "flex w-full flex-wrap items-center justify-between gap-2 py-2 pr-2 pl-5",
      )}
    >
      <div className="flex items-center gap-2.5 text-[13.5px] text-[var(--text-secondary)]">
        <Lock aria-hidden className="size-3.5 shrink-0" />
        <span>Remote images and other external content are blocked.</span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {canLoadOnce ? (
          <button type="button" onClick={onAllow} className={PROMPT_BUTTON_CLASS}>
            <ImageIcon aria-hidden className="size-4" />
            Load images
          </button>
        ) : null}
        {trustEmail ? (
          <button
            type="button"
            onClick={() => {
              addTrustedSender(trustEmail);
              onAllow();
            }}
            className={PROMPT_BUTTON_CLASS}
          >
            <ShieldCheck aria-hidden className="size-4" />
            Trust sender
          </button>
        ) : null}
      </div>
    </div>
  );
}

function LinkedPlainText({
  text,
  limit,
  confirmExternalLinks,
  onLinkClick,
}: {
  text: string;
  limit: number | null;
  confirmExternalLinks: boolean;
  onLinkClick: (event: MouseEvent) => void;
}) {
  const rewriteLink = useMailLinkRewriter(limit === null ? text : text.slice(0, limit), confirmExternalLinks);
  const parts = splitTextLinks(text);
  return (limit === null ? parts : limitTextLinks(parts, limit)).map(({ text: part, start, href }) =>
    href ? (
      <a
        key={start}
        href={rewriteLink({ href, text: part }) ?? href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => onLinkClick(event.nativeEvent)}
        className="cursor-pointer text-accent underline underline-offset-2 hover:decoration-2"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function PlainTextBody({
  text,
  expanded,
  confirmExternalLinks,
  onLinkClick,
  onToggle,
}: {
  text: string | null;
  expanded: boolean;
  confirmExternalLinks: boolean;
  onLinkClick: (event: MouseEvent) => void;
  onToggle: () => void;
}) {
  if (text === null) {
    return (
      <div className={READER_BLOCK_PADDING_CLASS}>
        <span className="text-[15px] text-muted-foreground">No message body</span>
      </div>
    );
  }
  const long = text.length > PLAINTEXT_COLLAPSE_THRESHOLD;
  return (
    <div className={READER_BLOCK_PADDING_CLASS}>
      <div className="max-w-[80ch] text-[16px] leading-[1.62] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        <LinkedPlainText
          text={text}
          limit={long && !expanded ? PLAINTEXT_COLLAPSE_THRESHOLD : null}
          confirmExternalLinks={confirmExternalLinks}
          onLinkClick={onLinkClick}
        />
        {long && !expanded ? "…" : null}
      </div>
      {long ? (
        <button
          type="button"
          onClick={onToggle}
          className="mt-3 min-h-6 cursor-pointer text-sm font-medium text-accent hover:underline"
        >
          {expanded ? "Show less" : `Show more (${Math.round(text.length / 1000)}k chars)`}
        </button>
      ) : null}
    </div>
  );
}

type BodyProps = { controller: MessageReaderController; view: MessageReaderViewModel };

type BodyKind = "pending" | "failed" | "reminder" | "reminder-loading" | "html" | "text";

function replacesMailWithReminder(view: MessageReaderViewModel) {
  return view.shouldReplaceBodyWithEventReminder && Boolean(view.eventReminderView);
}

function resolveBodyKind(controller: MessageReaderController, view: MessageReaderViewModel): BodyKind {
  if (controller.isDecrypting || controller.isBodyLoading) return "pending";
  if (controller.props.onRetryBody) return "failed";
  if (replacesMailWithReminder(view)) return "reminder";
  if (view.isReminderEventLoading) return "reminder-loading";
  return view.renderAsHtml ? "html" : "text";
}

function MailBody({
  controller,
  view,
  kind,
  onLinkClick,
}: BodyProps & { kind: BodyKind; onLinkClick: (event: MouseEvent) => void }) {
  const { isDark, showQuote, isBodyExpanded, dispatchChrome } = controller;
  if (kind === "pending") {
    return (
      <MessageBodyPending isDark={isDark} label={controller.isDecrypting ? undefined : "Loading message"} />
    );
  }
  if (kind === "failed" && controller.props.onRetryBody) {
    return <LoadError title="Couldn't load this message" onRetry={controller.props.onRetryBody} />;
  }
  if (kind === "text") {
    return (
      <PlainTextBody
        text={view.displayText ? (showQuote ? view.displayText : view.plaintextBody) : null}
        expanded={isBodyExpanded}
        confirmExternalLinks={controller.displaySettings.confirmExternalLinks}
        onLinkClick={onLinkClick}
        onToggle={() => dispatchChrome({ type: "toggle", field: "isBodyExpanded" })}
      />
    );
  }
  return (
    <div className={mailBodySurfaceClassName(isDark)}>
      {kind === "html" ? (
        <HtmlEmailRenderer
          key={view.message.id}
          prepared={view.prepared}
          quotesShown={showQuote}
          onClick={onLinkClick}
        />
      ) : kind === "reminder" && view.eventReminderView ? (
        <EventReminderMessageBody reminder={view.eventReminderView} isDark={isDark} />
      ) : (
        <EventReminderMessageBodyLoading isDark={isDark} />
      )}
    </div>
  );
}

function MailQuoteToggle({ controller, view, kind }: BodyProps & { kind: BodyKind }) {
  const { showQuote, dispatchMessageUi } = controller;
  const hasQuote = (kind === "html" && view.htmlHasQuote) || (kind === "text" && Boolean(view.plaintextQuote));
  if (!hasQuote) return null;
  return (
    <QuoteToggle
      shown={showQuote}
      onToggle={() => dispatchMessageUi({ type: "patch", patch: { showQuote: !showQuote } })}
    />
  );
}

export function MessageReaderContentControls({ controller, view }: BodyProps) {
  if (resolveBodyKind(controller, view) !== "html") return null;
  const { remoteContentPrompt, trackers } = view;
  return (
    <>
      <MessageReaderTrackerLine trackers={trackers} isMobile={controller.isMobile} />
      {remoteContentPrompt && (
        <RemoteContentPrompt
          canLoadOnce={remoteContentPrompt.canLoadOnce}
          trustEmail={remoteContentPrompt.canTrustSender ? controller.externalContentSenderEmail : null}
          onAllow={() => controller.setAllowExternalContent(true)}
        />
      )}
    </>
  );
}

export function MessageReaderBody({ controller, view }: BodyProps) {
  const {
    detailsBeside,
    isEventReminderEmail,
    linkedCalendarEvent,
  } = controller;
  const kind = resolveBodyKind(controller, view);
  const bodyPending = kind === "pending";
  const bodyRef = useRef<HTMLDivElement>(null);
  const [linkDialog, setLinkDialog] = useState<MailLinkDialogState | null>(null);
  const onLinkClick = (event: MouseEvent) => {
    const link = takeMailLinkClick(event);
    if (link) setLinkDialog({ open: true, link });
  };
  const prefersReducedMotion = usePrefersReducedMotion();
  const wasPendingRef = useRef(bodyPending);

  useLayoutEffect(() => {
    const wasPending = wasPendingRef.current;
    wasPendingRef.current = bodyPending;
    const body = bodyRef.current;
    if (!wasPending || bodyPending || !body) return;
    const fade = fadeInMailReaderContent(body, prefersReducedMotion);
    return () => fade?.cancel();
  }, [bodyPending, prefersReducedMotion]);

  return (
    <>
      {!detailsBeside && <MessageReaderContentControls controller={controller} view={view} />}
      <MailPage>
        {detailsBeside ? null : (
          <>
            <MessageReaderCalendarCards controller={controller} />
            <MessageReaderSimpleLoginSection controller={controller} />
            {isEventReminderEmail && linkedCalendarEvent && !replacesMailWithReminder(view) ? (
              <EventReminderSection
                eventId={linkedCalendarEvent.eventId}
                loading={linkedCalendarEvent.loading}
                deleted={linkedCalendarEvent.deleted}
                error={linkedCalendarEvent.error}
                onRetry={linkedCalendarEvent.onRetry}
                reminder={view.eventReminderView}
              />
            ) : null}
          </>
        )}
        <div ref={bodyRef}>
          <MailBody controller={controller} view={view} kind={kind} onLinkClick={onLinkClick} />
          <MailQuoteToggle controller={controller} view={view} kind={kind} />
        </div>
      </MailPage>
      {linkDialog ? (
        <MailLinkDialog state={linkDialog} onClose={() => setLinkDialog({ ...linkDialog, open: false })} />
      ) : null}
    </>
  );
}
