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
import { ChevronLeft, Loader2 } from "lucide-react";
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
        className="overflow-hidden border-border/50 bg-popover p-0 shadow-2xl"
      >
        <VisuallyHidden>
          <DialogTitle>Loading Settings</DialogTitle>
        </VisuallyHidden>
        <div className="flex min-h-[200px] items-center justify-center p-6">
          <div className="text-center">
            <Loader2 className="mx-auto mb-2 size-6 animate-spin text-muted-foreground" />
            <p className="text-xs text-muted-foreground">Loading…</p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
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
  const sidebarUser = {
    name: c.session?.user?.name,
    email: c.session?.user?.email,
    image: c.accountImage,
    onProfileClick: () => {
      c.paletteList.highlight(0);
      if (!beside) c.goForward("general");
    },
  };

  const renderView = (view: PaletteView) => (
    <CommandPaletteViewContent
      open={open}
      currentView={view}
      localSettings={localSettings}
      updateSetting={c.updateSetting}
      goBack={c.goBack}
      goForward={c.goForward}
      paletteList={c.paletteList}
      sections={c.sections}
      sidebarUser={sidebarUser}
      onClose={() => onOpenChange(false)}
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
            <CommandPaletteSettingsList
              list={c.paletteList}
              listRef={c.paletteList.listRef}
              inputRef={c.paletteList.inputRef}
              sections={c.sections}
              beside
              user={sidebarUser}
              topBar={
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  aria-label="Back to Calendar"
                  className="-ml-2 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-[8px] px-2 pl-1 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronLeft className="size-4" />
                  <span>Calendar</span>
                </button>
              }
            />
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
    <TransitionContainer
      viewKey={c.currentView}
      fill={c.isMobile}
      navigationDepth={c.chrome.navHistory.length}
    >
      {renderView(c.currentView)}
    </TransitionContainer>
  );

  if (c.isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
        <DrawerContent
          responsive
          responsiveHeight="92svh"
          className="flex flex-col overflow-hidden border-border/50 bg-background p-0 [--palette-view-height:100%] [--palette-view-max-height:100%]"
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
