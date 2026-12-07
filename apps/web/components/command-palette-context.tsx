"use client";

import {
  createContext,
  use,
  useRef,
  useState,
  ReactNode,
  RefObject,
  startTransition,
} from "react";
import type { CalendarEvent } from "@workspace/ui/components/calendar";
import type { EventEditorCloseHandle } from "./event-editor";

export type EventEditorMode = "modal" | "popover";

export interface EventEditorOptions {
  mode?: EventEditorMode;
  anchorPosition?: { x: number; y: number };
  eventViewMode?: "view" | "edit" | "duplicate";
}

export type EventViewMode = NonNullable<EventEditorOptions["eventViewMode"]>;

interface CommandPaletteContextType {
  isOpen: boolean;
  openPalette: () => void;
  closePalette: () => void;
  openEventEditor: (event: CalendarEvent, options?: EventEditorOptions) => void;
  openCalendarManagement: () => void;
  /** The event open in the side sheet, which stays open while the palette comes and goes. */
  panelEvent: CalendarEvent | null;
  panelViewMode: EventViewMode;
  panelEditorRef: RefObject<EventEditorCloseHandle | null>;
  closeEventPanel: () => void;
  eventEditorMode: EventEditorMode;
  popoverAnchorPosition: { x: number; y: number } | null;
  previewEvent: CalendarEvent | null;
  updatePreviewEvent: (updates: Partial<CalendarEvent>) => void;
  clearPreviewEvent: () => void;
}

const CommandPaletteContext = createContext<
  CommandPaletteContextType | undefined
>(undefined);

export function useCommandPalette() {
  const context = use(CommandPaletteContext);
  if (!context) {
    throw new Error(
      "useCommandPalette must be used within a CommandPaletteProvider",
    );
  }
  return context;
}

interface CommandPaletteProviderProps {
  children: ReactNode;
  CommandPaletteComponent: React.ComponentType<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    eventToEdit?: CalendarEvent | null;
    onEventSaved?: () => void;
    onEventEdit?: (event: CalendarEvent) => void;
    initialView?: string;
    eventEditorMode?: EventEditorMode;
    popoverAnchorPosition?: { x: number; y: number } | null;
    initialEventViewMode?: "view" | "edit" | "duplicate";
    previewEvent?: CalendarEvent | null;
    updatePreviewEvent?: (updates: Partial<CalendarEvent>) => void;
  }>;
}

export function CommandPaletteProvider({
  children,
  CommandPaletteComponent,
}: CommandPaletteProviderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [eventToEdit, setEventToEdit] = useState<CalendarEvent | null>(null);
  const [initialView, setInitialView] = useState<string>("main");
  const [eventEditorMode, setEventEditorMode] =
    useState<EventEditorMode>("modal");
  const [popoverAnchorPosition, setPopoverAnchorPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [initialEventViewMode, setInitialEventViewMode] = useState<
    "view" | "edit" | "duplicate"
  >("view");
  const [previewEvent, setPreviewEvent] = useState<CalendarEvent | null>(null);

  const openPalette = () => {
    setInitialView("main");
    setIsOpen(true);
  };

  const closePalette = () => {
    setIsOpen(false);
    setEventToEdit(null);
    setInitialView("main");
    setEventEditorMode("modal");
    setPopoverAnchorPosition(null);
    setInitialEventViewMode("view");
    setPreviewEvent(null);
  };

  const [panel, setPanel] = useState<{ event: CalendarEvent; viewMode: EventViewMode } | null>(
    null,
  );
  const panelEditorRef = useRef<EventEditorCloseHandle>(null);

  const openEventPanel = (event: CalendarEvent, viewMode: EventViewMode) => {
    // A copy, so asking for the same event again loads it again.
    const show = () => setPanel({ event: { ...event }, viewMode });
    if (panel && panelEditorRef.current) {
      panelEditorRef.current.requestLeave(show);
    } else {
      show();
    }
  };

  const openEventEditor = (event: CalendarEvent, options?: EventEditorOptions) => {
    if (options?.mode !== "popover") {
      openEventPanel(event, options?.eventViewMode ?? "view");
      return;
    }

    // The desktop popover positions itself relative to the preview event in the timeline. This must be committed in the same render as opening the editor; if we defer it in a transition, the first layout pass falls back to the raw click point and can overlap the event until a later recompute.
    setPreviewEvent({ ...event, isPreview: true });
    setEventToEdit(event);
    setEventEditorMode("popover");
    setPopoverAnchorPosition(options.anchorPosition || null);
    setInitialEventViewMode(options.eventViewMode || "view");
    setInitialView("event-editor");
    setIsOpen(true);
  };

  const updatePreviewEvent = (updates: Partial<CalendarEvent>) => {
    startTransition(() => {
      setPreviewEvent((prev) => (prev ? { ...prev, ...updates } : null));
    });
  };

  const clearPreviewEvent = () => {
    setPreviewEvent(null);
  };

  const openCalendarManagement = () => {
    setInitialView("calendars");
    setIsOpen(true);
  };

  const value: CommandPaletteContextType = {
    isOpen,
    openPalette,
    closePalette,
    openEventEditor,
    openCalendarManagement,
    panelEvent: panel?.event ?? null,
    panelViewMode: panel?.viewMode ?? "view",
    panelEditorRef,
    closeEventPanel: () => setPanel(null),
    eventEditorMode,
    popoverAnchorPosition,
    previewEvent,
    updatePreviewEvent,
    clearPreviewEvent,
  };

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPaletteComponent
        open={isOpen}
        onOpenChange={closePalette}
        eventToEdit={eventToEdit}
        onEventEdit={(event) =>
          openEventEditor(event, { eventViewMode: "view" })
        }
        initialView={initialView}
        eventEditorMode={eventEditorMode}
        popoverAnchorPosition={popoverAnchorPosition}
        initialEventViewMode={initialEventViewMode}
        previewEvent={previewEvent}
        updatePreviewEvent={updatePreviewEvent}
        onEventSaved={() => {
          setEventToEdit(null);
          setPreviewEvent(null);
        }}
      />
    </CommandPaletteContext.Provider>
  );
}
