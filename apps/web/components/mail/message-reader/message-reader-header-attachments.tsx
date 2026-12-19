"use client";

import Image from "next/image";
import {
  ChevronDown,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/ui/collapsible";
import { cn } from "@workspace/ui/lib/utils";
import { resolveAttachmentPreviewKind } from "@workspace/calendar-core";
import { PdfAttachmentThumbnail } from "@/components/mail/attachment-preview-dialog";
import { formatFileSize } from "@/components/mail/mail-helpers";
import { READER_BLOCK_CLASS } from "./constants";
import type {
  KeyedMailAttachment,
  MessageReaderController,
} from "@/components/mail/use-message-reader-controller";

/** A message's files as cards; with a label, every file of the thread behind a toggle. */
export function MessageReaderHeaderAttachments({
  controller,
  attachments,
  label,
  stacked = false,
}: {
  controller: MessageReaderController;
  attachments: KeyedMailAttachment[];
  label?: string;
  /** One full-width card under another, in the details sheet. */
  stacked?: boolean;
}) {
  if (attachments.length === 0) return null;
  const cards = (
    <ul className={cn("m-0 flex list-none p-0", stacked ? "flex-col gap-2" : "flex-wrap gap-3")}>
      {attachments.map(({ key, attachment }) => (
        <AttachmentCard key={key} controller={controller} attachment={attachment} stacked={stacked} />
      ))}
    </ul>
  );
  if (!label) return cards;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group -ml-1.5 flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[14.5px] text-[var(--text-secondary)] tabular-nums transition-colors hover:text-foreground pointer-coarse:min-h-11"
        >
          {label} ({attachments.length})
          <ChevronDown
            aria-hidden
            className="size-4 transition-transform group-data-[state=open]:rotate-180"
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">{cards}</CollapsibleContent>
    </Collapsible>
  );
}

function describeAttachment(attachment: KeyedMailAttachment["attachment"]) {
  const name = attachment.name?.trim() || "Attachment";
  const mimeType = attachment.type ?? "";
  const attachmentKey = attachment.blobId ?? `${name}:${mimeType}:${attachment.size ?? "inline"}`;
  return {
    name,
    detail: attachment.size ? formatFileSize(attachment.size) : (mimeType.split("/")[1]?.toUpperCase() ?? ""),
    previewKey: `${attachmentKey}:${name}:${mimeType}`,
    previewKind: resolveAttachmentPreviewKind(attachment),
    hasContent: Boolean(attachment.blobId || attachment.content != null),
  };
}

function AttachmentIcon({ isImage, canPreview }: { isImage: boolean; canPreview: boolean }) {
  const CardIcon = isImage ? ImageIcon : canPreview ? FileText : Paperclip;
  return <CardIcon aria-hidden className="size-5 shrink-0 text-[var(--icon-secondary)]" />;
}

function AttachmentLabel({ name, detail, stacked }: { name: string; detail: string; stacked: boolean }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className={cn("truncate text-[14.5px] leading-[1.35] font-[550]", !stacked && "max-w-60")} title={name}>
        {name}
      </span>
      {detail ? (
        <span className="text-[13.5px] leading-[1.4] text-muted-foreground tabular-nums">{detail}</span>
      ) : null}
    </span>
  );
}

function AttachmentCard({
  controller,
  attachment,
  stacked,
}: {
  controller: MessageReaderController;
  attachment: KeyedMailAttachment["attachment"];
  stacked: boolean;
}) {
  const {
    attachmentHoverPreviews,
    loadingAttachmentPreviewKey,
    handleLoadAttachmentHoverPreview,
    props,
  } = controller;
  const { onPreviewAttachment, onDownloadAttachment, onLoadAttachmentPreview } = props;
  const { name, detail, previewKey, previewKind, hasContent } = describeAttachment(attachment);
  const canPreview = Boolean(hasContent && onPreviewAttachment && previewKind);
  const canDownload = Boolean(hasContent && onDownloadAttachment);
  const open = canPreview
    ? () => onPreviewAttachment?.(attachment)
    : canDownload
      ? () => onDownloadAttachment?.(attachment)
      : undefined;
  const loadHoverPreview =
    canPreview && onLoadAttachmentPreview
      ? () => handleLoadAttachmentHoverPreview(attachment, previewKey)
      : undefined;
  const offersBoth = canPreview && canDownload;

  return (
    <li className={cn(READER_BLOCK_CLASS, "group/attachment relative flex h-14 max-w-full min-w-0 items-center text-foreground")}>
      <button
        type="button"
        onClick={open}
        onMouseEnter={loadHoverPreview}
        onFocus={loadHoverPreview}
        aria-label={`${canPreview ? "Preview" : "Download"} ${name} ${detail}`.trim()}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-[13px] rounded-[inherit] pl-5 text-left transition-colors hover:bg-[var(--cta-secondary-hover)]",
          open ? "cursor-pointer" : "cursor-default",
          offersBoth ? "pr-1" : "pr-5",
        )}
      >
        <AttachmentIcon isImage={previewKind === "image"} canPreview={canPreview} />
        <AttachmentLabel name={name} detail={detail} stacked={stacked} />
      </button>
      {loadHoverPreview ? (
        <AttachmentHoverPreview
          name={name}
          preview={attachmentHoverPreviews[previewKey]}
          loading={loadingAttachmentPreviewKey === previewKey}
          stacked={stacked}
        />
      ) : null}
      {offersBoth ? (
        <button
          type="button"
          onClick={() => onDownloadAttachment?.(attachment)}
          aria-label={`Download ${name}`}
          className="mr-2 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-[var(--icon-secondary)] transition-colors hover:bg-[var(--cta-secondary-hover)] hover:text-foreground pointer-coarse:size-11"
        >
          <Download aria-hidden className="size-[18px]" />
        </button>
      ) : null}
    </li>
  );
}

function AttachmentHoverPreview({
  name,
  preview,
  loading,
  stacked,
}: {
  name: string;
  preview: MessageReaderController["attachmentHoverPreviews"][string] | undefined;
  loading: boolean;
  stacked: boolean;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute bottom-full left-0 z-30 mb-2 hidden group-hover/attachment:block group-focus-within/attachment:block",
        stacked ? "w-full" : "w-[min(22rem,calc(100vw-2rem))]",
      )}
    >
      <div className="overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-md">
        {loading ? (
          <div className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            Loading preview
          </div>
        ) : preview?.kind === "image" ? (
          <div className="p-2">
            <Image
              src={preview.url}
              alt={name}
              width={352}
              height={176}
              unoptimized
              className="max-h-44 w-full rounded-lg object-contain"
            />
          </div>
        ) : preview?.kind === "text" ? (
          <pre className="max-h-44 overflow-hidden px-4 py-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap">
            {preview.text}
          </pre>
        ) : preview?.kind === "pdf" ? (
          <div className="flex flex-col gap-2 p-2">
            <PdfAttachmentThumbnail url={preview.url} />
            <div className="px-1 text-xs text-muted-foreground">Open it to read the whole document.</div>
          </div>
        ) : (
          <div className="px-3 py-2 text-sm text-muted-foreground">Preview unavailable.</div>
        )}
      </div>
    </div>
  );
}
