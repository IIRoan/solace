"use client";

import { useState } from "react";
import type { CalendarEvent } from "@workspace/ui/components/calendar";
import { useCommandPalette } from "@/components/command-palette-context";
import { EventEditor } from "@/components/event-editor";
import { useSettings } from "@/hooks/use-settings";

/** The opened event beside the grid, or in a drawer on a phone; it follows changes made to the event elsewhere. */
export function CalendarEventPanel({ events }: { events: readonly CalendarEvent[] }) {
  const { closeEventPanel, isOpen, panelEditorRef, panelEvent, panelViewMode } =
    useCommandPalette();
  const { settings } = useSettings();
  const [shown, setShown] = useState({ opened: panelEvent, event: panelEvent });

  const known = shown.opened === panelEvent ? shown.event : panelEvent;
  const latest =
    panelEvent?.id && panelViewMode !== "duplicate"
      ? events.find((event) => event.id === panelEvent.id)
      : undefined;
  // A copy, so the editor loads it even when it showed this version before.
  const event = latest && JSON.stringify(latest) !== JSON.stringify(known) ? { ...latest } : known;
  if (shown.opened !== panelEvent || shown.event !== event) {
    setShown({ opened: panelEvent, event });
  }

  if (!settings) return null;
  return (
    <EventEditor
      open={panelEvent !== null}
      onOpenChange={(open) => {
        if (!open) closeEventPanel();
      }}
      eventToEdit={event}
      initialEventViewMode={event === panelEvent ? panelViewMode : "view"}
      onBack={closeEventPanel}
      localSettings={settings}
      keyboardActive={!isOpen}
      closeHandleRef={panelEditorRef}
    />
  );
}
