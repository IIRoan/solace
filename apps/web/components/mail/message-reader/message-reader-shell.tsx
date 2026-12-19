"use client";

import { Copy } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";
import { Button } from "@workspace/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import type { MessageReaderController, MessageReaderViewModel } from "@/components/mail/use-message-reader-controller";
import { READER_COLUMN_CLASS } from "./constants";
import { MessageReaderToolbar } from "./message-reader-toolbar";
import { MessageReaderTitle } from "./message-reader-title";
import { MessageReaderHeader } from "./message-reader-header";
import { MessageReaderThreadStack } from "./message-reader-thread-stack";
import { MessageReaderBody } from "./message-reader-body";
import { MessageReaderHeaderAttachments } from "./message-reader-header-attachments";
import { MessageReaderDetails } from "./message-reader-details";
import { MessageReaderReplyBar } from "./message-reader-reply-bar";
import { ReaderProgressLine } from "./reader-loading";

export function MessageReaderShell({
  controller,
  view,
}: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { detailsBeside, isMobile, showRawHtmlDialog, dispatchChrome } = controller;
  const { displayHtml, orderedConversationMessages, message } = view;
  const conversationThreadKey =
    orderedConversationMessages[0]?.threadId ??
    orderedConversationMessages[0]?.id ??
    message?.id ??
    "";

  const handleCopySource = async () => {
    try {
      await navigator.clipboard.writeText(displayHtml);
      toast.success("Copied");
    } catch {
      toast.error("Unable to copy. Select the source and copy it manually.");
    }
  };

  const sheet = (
    <div
      className={cn(
        "@container/reader relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-card",
        !isMobile && "rounded-sheet",
      )}
    >
      {controller.isBodyLoading || controller.isDecrypting ? <ReaderProgressLine /> : null}
      <MessageReaderToolbar controller={controller} view={view} />
      <MessageReaderThreadStack
        key={conversationThreadKey}
        controller={controller}
        view={view}
        title={<MessageReaderTitle controller={controller} view={view} />}
      >
        <article className="flex flex-col gap-5 pb-3 max-md:gap-4">
          {!detailsBeside && <MessageReaderHeader controller={controller} view={view} />}
          <div className={cn(READER_COLUMN_CLASS, "flex flex-col gap-3")}>
            {controller.props.decryptError && (
              <div className="rounded-2xl bg-destructive/10 px-5 py-3 text-sm text-destructive">
                {controller.props.decryptError}
              </div>
            )}
            <MessageReaderBody controller={controller} view={view} />
            {detailsBeside ? null : (
              <MessageReaderHeaderAttachments
                controller={controller}
                attachments={controller.displayAttachmentItems}
              />
            )}
          </div>
        </article>
      </MessageReaderThreadStack>
      <MessageReaderReplyBar controller={controller} view={view} />
      <Dialog
        open={showRawHtmlDialog}
        onOpenChange={(open) =>
          dispatchChrome({ type: "patch", patch: { showRawHtmlDialog: open } })
        }
      >
        <DialogContent
          className="flex flex-col w-[90vw] max-w-4xl max-h-[80vh]"
          variant="center"
        >
          <DialogHeader className="shrink-0 flex-row items-center justify-between gap-3 px-6 pt-6 pb-4 pr-12 border-b border-border/60">
            <DialogTitle className="text-base">HTML source</DialogTitle>
            <Button variant="outline" size="sm" onClick={handleCopySource} disabled={!displayHtml}>
              <Copy />
              Copy source
            </Button>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-auto overscroll-contain px-6 py-4">
            <pre className="text-xs font-mono text-foreground/80 whitespace-pre-wrap break-all select-all">
              {displayHtml}
            </pre>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 gap-3">
      {sheet}
      {detailsBeside ? <MessageReaderDetails controller={controller} view={view} /> : null}
    </div>
  );
}
