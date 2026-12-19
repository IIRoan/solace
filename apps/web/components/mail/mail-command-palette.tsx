"use client";

import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";
import { usePaletteBeside } from "@/hooks/use-palette-beside";
import { PaletteBesidePanes } from "@/components/command-palette/palette-beside";
import { PALETTE_BESIDE_DIALOG_CLASS } from "@/components/command-palette/palette-styles";
import { CommandPaletteSettingsList } from "@/components/command-palette/settings-list";
import { TransitionContainer } from "@/components/command-palette/transition-container";
import type { MailPaletteView } from "./mail-command-palette-ui-state";
import {
  MailCommandPaletteViewContent,
  type MailCommandPaletteViewContentProps,
} from "./mail-command-palette-view-content";
import { useMailCommandPaletteController } from "./use-mail-command-palette-controller";
import type { JmapIdentity, JmapMailbox, LabelDef } from "@/lib/mail/types";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";

const EMPTY_MAILBOXES: JmapMailbox[] = [];
const EMPTY_LABELS: LabelDef[] = [];
const EMPTY_IDENTITIES: JmapIdentity[] = [];

export interface MailCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mailboxes?: JmapMailbox[];
  onCreateMailbox?: (name: string) => Promise<void>;
  onDeleteMailbox?: (id: string) => Promise<void>;
  onRenameMailbox?: (id: string, name: string) => Promise<void>;
  onReorderMailboxes?: (reordered: JmapMailbox[]) => void;
  labels?: LabelDef[];
  onCreateLabel?: (name: string, color: string) => Promise<LabelDef | null>;
  onUpdateLabel?: (
    labelId: string,
    updates: { name: string; color: string },
  ) => Promise<void>;
  onDeleteLabel?: (id: string) => Promise<void>;
  initialView?: string;
  mailConnection?: MailConnection | null;
  identities?: JmapIdentity[];
}

export function MailCommandPalette({
  open,
  onOpenChange,
  mailboxes = EMPTY_MAILBOXES,
  onCreateMailbox,
  onDeleteMailbox,
  onRenameMailbox,
  onReorderMailboxes,
  labels = EMPTY_LABELS,
  onCreateLabel,
  onUpdateLabel,
  onDeleteLabel,
  initialView,
  mailConnection = null,
  identities = EMPTY_IDENTITIES,
}: MailCommandPaletteProps) {
  const beside = usePaletteBeside();
  const c = useMailCommandPaletteController({
    open,
    onOpenChange,
    mailboxes,
    onCreateMailbox,
    onDeleteMailbox,
    onRenameMailbox,
    onReorderMailboxes,
    labels,
    onCreateLabel,
    onUpdateLabel,
    onDeleteLabel,
    initialView,
    mailConnection,
    beside,
  });
  const sidebarUser = {
    name: c.session?.user?.name,
    email: c.session?.user?.email,
    image: c.accountImage,
    onProfileClick: () => {
      c.paletteList.highlight(0);
      if (!beside) c.goForward("general");
    },
  };
  const viewProps: MailCommandPaletteViewContentProps = {
    open,
    currentView: c.currentView,
    paletteList: c.paletteList,
    sections: c.sections,
    sidebarUser,
    onClose: () => onOpenChange(false),
    goBack: c.goBack,
    goForward: c.goForward,
    localSettings: c.localSettings,
    updateSetting: c.updateSetting,
    passkeyAddMode: c.chrome.passkeyAddMode,
    privateSearchIndex: c.privateSearchIndex,
    sessionName: c.session?.user?.name,
    sessionEmail: c.session?.user?.email,
    accountImage: c.accountImage,
    sessionLoading: c.sessionLoading,
    deletingAccount: c.busy.deletingAccount,
    changingPassword: c.busy.changingPassword,
    updatingProfile: c.busy.updatingProfile,
    hasPasswordAccount: c.hasPasswordAccount,
    handleDeleteAccount: c.handleDeleteAccount,
    handleChangePassword: c.handleChangePassword,
    handleUpdateProfile: c.handleUpdateProfile,
    mailboxes: c.mailboxes,
    onCreateMailbox: c.onCreateMailbox,
    onDeleteMailbox: c.onDeleteMailbox,
    onRenameMailbox: c.onRenameMailbox,
    onReorderMailboxes: c.onReorderMailboxes,
    labels: c.labels,
    onCreateLabel: c.onCreateLabel,
    onUpdateLabel: c.onUpdateLabel,
    onDeleteLabel: c.onDeleteLabel,
    mailConnection,
    identities,
    userId: c.session?.user?.id ?? null,
  };
  const nested = c.currentView !== "main";
  const detailView = nested ? c.currentView : (c.paletteList.highlighted?.id as MailPaletteView | undefined);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="spotlight"
        showClose={false}
        aria-describedby={undefined}
        className={
          beside
            ? PALETTE_BESIDE_DIALOG_CLASS
            : "flex flex-col overflow-hidden rounded-xl border-[var(--border-secondary)] bg-[var(--bg-l3-solid)] p-0 shadow-[var(--shadow-l3)]"
        }
      >
        <div style={{ display: "contents" }}>
          <VisuallyHidden>
            <DialogTitle>Mail settings</DialogTitle>
          </VisuallyHidden>
          {beside ? (
            <PaletteBesidePanes
              list={
                <CommandPaletteSettingsList
                  list={c.paletteList}
                  listRef={c.paletteList.listRef}
                  inputRef={c.paletteList.inputRef}
                  sections={c.sections}
                  beside
                  user={sidebarUser}
                />
              }
              nested={nested}
              detailKey={detailView ?? "none"}
              detailRef={c.paletteList.detailRef}
              detail={detailView ? <MailCommandPaletteViewContent {...viewProps} currentView={detailView} /> : null}
            />
          ) : (
            <TransitionContainer
              viewKey={c.currentView}
              navigationDepth={c.chrome.navHistory.length}
            >
              <MailCommandPaletteViewContent {...viewProps} />
            </TransitionContainer>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
