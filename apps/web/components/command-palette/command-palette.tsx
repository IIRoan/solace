"use client";

import type { CalendarEvent } from "@workspace/ui/components/calendar";
import { EventEditor } from "../event-editor";
import { TransitionContainer } from "./transition-container";
import { CommandPaletteViewContent } from "./command-palette-view-content";
import { CommandPaletteDesktopDialog } from "./command-palette-desktop-dialog";
import { useCommandPaletteController } from "./use-command-palette-controller";
import { PaletteBesidePanes } from "./palette-beside";
import { CommandPaletteSettingsList } from "./settings-list";
import type { PaletteView } from "./constants";
import { usePaletteBeside } from "@/hooks/use-palette-beside";
import { cn } from "@workspace/ui/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
} from "@workspace/ui/components/ui/drawer";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";
import { Loader2 } from "lucide-react";
import type { EventEditorMode } from "../command-palette-context";

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventToEdit?: CalendarEvent | null;
  onEventSaved?: () => void;
  initialView?: string;
  eventEditorMode?: EventEditorMode;
  popoverAnchorPosition?: { x: number; y: number } | null;
  initialEventViewMode?: "view" | "edit" | "duplicate";
  previewEvent?: CalendarEvent | null;
  updatePreviewEvent?: (updates: Partial<CalendarEvent>) => void;
};

function CommandPaletteLoadingDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        variant="spotlight"
        showClose={false}
        aria-describedby={undefined}
        className="overflow-hidden p-0 bg-popover border-border/50 shadow-2xl"
      >
        <VisuallyHidden>
          <DialogTitle>Loading Settings</DialogTitle>
        </VisuallyHidden>
        <div className="flex items-center justify-center min-h-[200px] p-6">
          <div className="text-center">
            <Loader2 className="size-6 animate-spin mx-auto mb-2 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">Loading…</p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CommandPaletteShortcutsFooter({ beside = false }: { beside?: boolean }) {
  return (
    <div
      className={cn(
        "text-xs text-muted-foreground flex items-center shrink-0",
        beside ? "px-3 pt-3 pb-1" : "px-3 py-2 border-t border-border/50",
      )}
    >
      <span className="hidden sm:flex items-center gap-2">
        <kbd className="px-1.5 py-0.5 bg-muted rounded text-[11px] font-medium">
          ↑↓
        </kbd>{" "}
        to navigate
        <kbd className="px-1.5 py-0.5 bg-muted rounded text-[11px] font-medium">
          ↵
        </kbd>{" "}
        to select
      </span>
    </div>
  );
}

export function CommandPalette({
  open,
  onOpenChange,
  eventToEdit,
  onEventSaved,
  initialView = "main",
  eventEditorMode = "modal",
  popoverAnchorPosition = null,
  initialEventViewMode = "view",
  updatePreviewEvent,
}: CommandPaletteProps) {
  const beside = usePaletteBeside();
  const c = useCommandPaletteController({
    open,
    onOpenChange,
    initialView,
    beside,
  });

  if (c.loading || !c.localSettings) {
    return (
      <CommandPaletteLoadingDialog open={open} onOpenChange={onOpenChange} />
    );
  }

  if (c.currentView === "event-editor") {
    return (
      <EventEditor
        open={open}
        onOpenChange={onOpenChange}
        eventToEdit={eventToEdit}
        onEventSaved={onEventSaved}
        onBack={() => onOpenChange(false)}
        localSettings={c.localSettings}
        editorMode={eventEditorMode}
        anchorPosition={popoverAnchorPosition}
        initialEventViewMode={initialEventViewMode}
        updatePreviewEvent={updatePreviewEvent}
      />
    );
  }

  const localSettings = c.localSettings;
  const renderView = (view: PaletteView) => (
    <CommandPaletteViewContent
      open={open}
      currentView={view}
      localSettings={localSettings}
      updateSetting={c.updateSetting}
      goBack={c.goBack}
      goForward={c.goForward}
      paletteList={c.paletteList}
      saving={c.busy.saving}
      handleReset={c.handleReset}
      deletingAccount={c.busy.deletingAccount}
      handleDeleteAccount={c.handleDeleteAccount}
      accountName={c.session?.user?.name}
      accountEmail={c.session?.user?.email}
      accountImage={c.accountImage}
      sessionLoading={c.sessionLoading}
      changingPassword={c.busy.changingPassword}
      hasPasswordAccount={c.hasPasswordAccount}
      handleChangePassword={c.handleChangePassword}
      updatingProfile={c.busy.updatingProfile}
      handleUpdateProfile={c.handleUpdateProfile}
      passkeyAddMode={c.chrome.passkeyAddMode}
      setSubscriptionEditCalendarId={c.setSubscriptionEditCalendarId}
      activeSubscriptionEditCalendarId={c.activeSubscriptionEditCalendarId}
    />
  );

  if (beside) {
    const pageOpen = c.currentView !== "main";
    const highlighted = c.paletteList.highlighted;
    return (
      <CommandPaletteDesktopDialog
        open={open}
        onOpenChange={onOpenChange}
        title={c.title}
        beside
      >
        <PaletteBesidePanes
          list={
            <>
              <CommandPaletteSettingsList list={c.paletteList} listRef={c.paletteList.listRef} inputRef={c.paletteList.inputRef} beside />
              <CommandPaletteShortcutsFooter beside />
            </>
          }
          nested={pageOpen}
          detailKey={pageOpen ? c.currentView : highlighted?.id ?? "none"}
          detailRef={c.paletteList.detailRef}
          detail={
            pageOpen
              ? renderView(c.currentView)
              : highlighted
                ? renderView(highlighted.targetView as PaletteView)
                : null
          }
        />
      </CommandPaletteDesktopDialog>
    );
  }

  const paletteContent = (
    <>
      <TransitionContainer
        viewKey={c.currentView}
        fill={c.isMobile}
        navigationDepth={c.chrome.navHistory.length}
      >
        {renderView(c.currentView)}
      </TransitionContainer>
      {!c.isMobile && <CommandPaletteShortcutsFooter />}
    </>
  );

  if (c.isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
        <DrawerContent
          responsive
          responsiveHeight="90svh"
          className="bg-popover border-border/50 flex flex-col overflow-hidden p-0 [--palette-view-height:100%] [--palette-view-max-height:100%]"
        >
          <VisuallyHidden>
            <DrawerTitle>{c.title}</DrawerTitle>
          </VisuallyHidden>
          {paletteContent}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <CommandPaletteDesktopDialog
      open={open}
      onOpenChange={onOpenChange}
      title={c.title}
      beside={false}
    >
      {paletteContent}
    </CommandPaletteDesktopDialog>
  );
}
