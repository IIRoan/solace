"use client";

import dynamic from "next/dynamic";
import { PageLoadingOverlay } from "@workspace/ui/components/ui";
import {
  ConfirmationDialogContent,
  Dialog,
} from "@workspace/ui/components/ui/dialog";
import { Button } from "@workspace/ui/components/ui/button";
import { createLogger } from "@workspace/logger";
import { getMailboxDisplayName } from "@/lib/mail/mail-mailbox-roles";
import { PrivateSearchIndexPrompt } from "@/components/command-palette/private-search-index-prompt";
import { AttachmentPreviewDialog } from "@/components/mail/attachment-preview-dialog";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";

const log = createLogger("mail-app-overlays");

// The rich-text editor is Mail's largest dependency, so it loads once the inbox is showing instead of before it.
const ComposeDialog = dynamic(
  () => import("@/components/mail/compose-dialog").then((m) => m.ComposeDialog),
  { ssr: false },
);

// The settings menu brings every settings page with it, so it loads after the inbox too.
const MailCommandPalette = dynamic(
  () => import("@/components/mail/mail-command-palette").then((m) => m.MailCommandPalette),
  { ssr: false },
);

const SenderListDialog = dynamic(
  () => import("@/components/mail/sender-list-dialog").then((m) => m.SenderListDialog),
  { ssr: false },
);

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
    senderListRequest,
    patchListChrome,
    emptyFolderLabel,
    selectedMailbox,
    handleEmptyMailbox,
    hasMoreMessages,
    isOverlayLoading,
  } = controller;

  const mailConnection = activeMailbox
    ? { client: activeMailbox.client, session: activeMailbox.session }
    : null;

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
        onUpdateLabel={(id, updates) => handleUpdateLabel(id, updates)}
        onDeleteLabel={(id) => handleDeleteLabel(id)}
        mailConnection={mailConnection}
        identities={activeMailbox?.pickerIdentities}
      />

      <PrivateSearchIndexPrompt open query={debouncedMailListSearch} />

      <ComposeDialog
        identities={activeMailbox?.pickerIdentities ?? []}
        fallbackFromEmail={activeMailbox?.email ?? accountEmail}
        onClose={() => handleDismissCompose()}
        onSend={handleSendMessage}
        onImageUpload={handleComposeImageUpload}
        activeMailbox={mailConnection}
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
        <ConfirmationDialogContent
          title={`${emptyFolderLabel}?`}
          description={emptyFolderConsequence(
            selectedMailbox ? getMailboxDisplayName(selectedMailbox) : "this folder",
            activeMailbox?.messages.length ?? 0,
            hasMoreMessages,
          )}
        >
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
        </ConfirmationDialogContent>
      </Dialog>

      <SenderListDialog
        request={senderListRequest}
        connection={mailConnection}
        onClose={() => patchListChrome({ senderListRequest: null })}
      />

      <PageLoadingOverlay
        isLoading={isOverlayLoading}
        messageContext="DATA_SYNC"
        enableCycling
        priority
      />
    </>
  );
}
