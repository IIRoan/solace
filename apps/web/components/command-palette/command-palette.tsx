"use client";

import type { CalendarEvent } from "@workspace/ui/components/calendar";
import { EventEditor } from "@/components/event-editor";
import { SettingsDialog, SettingsBackButton } from "@/components/settings/settings-dialog";
import { SettingsPanes } from "@/components/settings/settings-panes";
import { CommandPaletteSettingsList } from "./settings-list";
import { usePaletteBeside } from "@/hooks/use-palette-beside";
import { CommandPaletteViewContent } from "./command-palette-view-content";
import { useCommandPaletteController } from "./use-command-palette-controller";
import type { PaletteView } from "./constants";
import { Loader2 } from "lucide-react";
import type { EventEditorMode } from "@/components/command-palette-context";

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
    if (initialView === "event-editor") return null;
    return (
      <SettingsDialog open={open} onOpenChange={onOpenChange} title="Loading settings">
        <div className="p-5">
          <SettingsBackButton app="Calendar" onClose={() => onOpenChange(false)} />
          <Loader2 className="mx-auto mt-12 size-6 animate-spin text-muted-foreground" />
        </div>
      </SettingsDialog>
    );
  }

  if (initialView === "event-editor") {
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
      c.paletteList.search("");
      if (!beside) c.goForward("general");
    },
  };

  const renderView = (view: PaletteView) => (
    <CommandPaletteViewContent
      open={open}
      currentView={view}
      previousView={c.chrome.navHistory.at(-2) === "main" && beside
        ? c.paletteList.highlighted?.targetView
        : c.chrome.navHistory.at(-2)}
      localSettings={localSettings}
      updateSetting={c.updateSetting}
      goBack={c.goBack}
      goForward={c.goForward}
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

  const detailView = c.currentView === "main"
    ? (c.paletteList.highlighted?.targetView as PaletteView | undefined)
    : c.currentView;
  return (
    <SettingsDialog open={open} onOpenChange={onOpenChange} onEscapeKeyDown={c.paletteList.onEscape} title={c.title}>
      <SettingsPanes
        beside={beside}
        depth={c.chrome.navHistory.length}
        list={
          <CommandPaletteSettingsList
            list={c.paletteList}
            listRef={c.paletteList.listRef}
            inputRef={c.paletteList.inputRef}
            sections={c.sections}
            beside={beside}
            user={sidebarUser}
            topBar={<SettingsBackButton app="Calendar" onClose={() => onOpenChange(false)} />}
          />
        }
        detailKey={detailView ?? "none"}
        detailRef={c.paletteList.detailRef}
        detail={detailView ? renderView(detailView) : null}
      />
    </SettingsDialog>
  );
}
