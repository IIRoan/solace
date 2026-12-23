import { useEffect, useEffectEvent, useRef } from "react";
import { isEventNotFoundError } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { toast } from "@workspace/ui/lib/toast";

const log = createLogger("linked-event");

function openLinkedEvent(eventId: string, openEvent: (eventId: string) => Promise<void>) {
  openEvent(eventId).catch((error: unknown) => {
    log.error("Failed to open a linked event:", error);
    if (isEventNotFoundError(error)) {
      toast.error("This event is no longer in your calendar.");
      return;
    }
    toast.error("Couldn't open the event", {
      description: "Check your connection and try again.",
      action: { label: "Try again", onClick: () => openLinkedEvent(eventId, openEvent) },
    });
  });
}

/** Opens the event a link names once Calendar is ready, and offers another try when it doesn't load. */
export function useLinkedEvent(
  eventId: string | null | undefined,
  ready: boolean,
  openEvent: (eventId: string) => Promise<void>,
) {
  const handledEventIdRef = useRef<string | null>(null);

  const open = useEffectEvent((id: string) => openLinkedEvent(id, openEvent));

  useEffect(() => {
    if (!eventId || !ready || handledEventIdRef.current === eventId) return;
    handledEventIdRef.current = eventId;
    open(eventId);
  }, [eventId, ready]);
}
