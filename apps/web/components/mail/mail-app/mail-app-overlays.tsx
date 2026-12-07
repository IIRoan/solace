"use client";

import { PageLoadingOverlay } from "@workspace/ui/components/ui";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { Button } from "@workspace/ui/components/ui/button";
import { createLogger } from "@workspace/logger";
import { getMailboxDisplayName } from "@/lib/mail/mail-mailbox-roles";
import { MailCommandPalette } from "../mail-command-palette";
import { PrivateSearchIndexPrompt } from "../../command-palette/private-search-index-prompt";
import { ComposeDialog } from "../compose-dialog";
import { AttachmentPreviewDialog } from "../attachment-preview-dialog";
import type { MailAppContentController } from "../use-mail-app-content-controller";

const log = createLogger("mail-app-overlays");

// Only the first page is loaded, so the count is exact only once every message is.
function emptyFolderConsequence(folder: string, loadedCount: number, hasMore: boolean) {
  if (hasMore) return `Every message in ${folder} is permanently deleted. You can’t undo this.`;
  if (loadedCount === 1) return `The 1 message in ${folder} is permanently deleted. You can’t undo this.`;
  return `All ${loadedCount} messages in ${folder} are permanently deleted. You can’t undo this.`;
}

export function MailAppOverlays({
  controller,
}: {
  controller: MailAppContentController;
}) {
  const {
    isPaletteOpen,
    handlePaletteOpenChange,
    paletteInitialView,
    debouncedMailListSearch,
    activeMailbox,
    handleCreateMailbox,
    handleDeleteMailbox,
    handleRenameMailbox,
    handleReorderMailboxes,
    labels,
    handleCreateLabel,
    handleUpdateLabel,
    handleDeleteLabel,
    accountEmail,
    handleDismissCompose,
    handleSendMessage,
    composeScheduling,
    handleComposeImageUpload,
    handleExpandCompose,
    isBusy,
    attachmentPreview,
    closeAttachmentPreview,
    emptyFolderOpen,
    patchListChrome,
    emptyFolderLabel,
    selectedMailbox,
    handleEmptyMailbox,
    hasMoreMessages,
    isOverlayLoading,
  } = controller;

  return (
    <>
      <MailCommandPalette
        open={isPaletteOpen}
        onOpenChange={handlePaletteOpenChange}
        initialView={paletteInitialView}
        mailboxes={activeMailbox?.mailboxes ?? []}
        onCreateMailbox={(name) => handleCreateMailbox(name)}
        onDeleteMailbox={(id) => handleDeleteMailbox(id)}
        onRenameMailbox={(id, name) => handleRenameMailbox(id, name)}
        onReorderMailboxes={(reordered) =>
          void handleReorderMailboxes(reordered).catch((error) =>
            log.error("Failed to reorder mailboxes", error),
          )
        }
        labels={labels}
        onCreateLabel={(name, color) => handleCreateLabel(name, color)}
        onUpdateLabel={(id, updates) =>
          void handleUpdateLabel(id, updates).catch((error) =>
            log.error("Failed to update label", error),
          )
        }
        onDeleteLabel={(id) => handleDeleteLabel(id)}
        mailConnection={
          activeMailbox
            ? { client: activeMailbox.client, session: activeMailbox.session }
            : null
        }
        identities={activeMailbox?.pickerIdentities}
      />

      <PrivateSearchIndexPrompt open query={debouncedMailListSearch} />

      <ComposeDialog
        identities={activeMailbox?.pickerIdentities ?? []}
        fallbackFromEmail={activeMailbox?.email ?? accountEmail}
        onClose={() => handleDismissCompose()}
        onSend={handleSendMessage}
        onImageUpload={handleComposeImageUpload}
        activeMailbox={
          activeMailbox
            ? {
                client: activeMailbox.client,
                session: activeMailbox.session,
              }
            : null
        }
        onExpand={handleExpandCompose}
        scheduling={composeScheduling}
        isBusy={isBusy}
      />

      <AttachmentPreviewDialog
        preview={attachmentPreview}
        onOpenChange={(open) => {
          if (!open) {
            closeAttachmentPreview();
          }
        }}
      />

      <Dialog
        open={emptyFolderOpen}
        onOpenChange={(open) => patchListChrome({ emptyFolderOpen: open })}
      >
        <DialogContent
          showClose={false}
          className="max-w-md p-0 overflow-hidden bg-popover border-border/50 shadow-2xl"
        >
          <DialogHeader className="px-5 pt-5 pb-3">
            <DialogTitle>{emptyFolderLabel}?</DialogTitle>
            <DialogDescription>
              {emptyFolderConsequence(
                selectedMailbox ? getMailboxDisplayName(selectedMailbox) : "this folder",
                activeMailbox?.messages.length ?? 0,
                hasMoreMessages,
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="px-5 py-4 border-t border-border/50 gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => patchListChrome({ emptyFolderOpen: false })}
              disabled={isBusy}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={isBusy}
              onClick={() => {
                patchListChrome({ emptyFolderOpen: false });
                void handleEmptyMailbox().catch((error) =>
                  log.error("Failed to empty folder", error),
                );
              }}
            >
              {emptyFolderLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PageLoadingOverlay
        isLoading={isOverlayLoading}
        messageContext="DATA_SYNC"
        enableCycling
        priority
      />
    </>
  );
}
