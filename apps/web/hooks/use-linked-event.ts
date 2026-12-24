import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isEventNotFoundError, type CalendarEvent } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { toast } from "@workspace/ui/lib/toast";

const log = createLogger("linked-event");

/** Shows the event a link names once Calendar is ready, and offers another try when it doesn't load. */
export function useLinkedEvent({
  eventId,
  ready,
  load,
  show,
}: {
  eventId: string | null | undefined;
  ready: boolean;
  load: (eventId: string) => Promise<CalendarEvent>;
  show: (event: CalendarEvent) => void;
}) {
  const handledEventIdRef = useRef<string | null>(null);
  const offerRef = useRef<string | number | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const read = useEffectEvent(load);
  // Loading takes a while, and what is open by then decides whether showing it has to ask first.
  const present = useEffectEvent(show);

  useEffect(() => {
    if (!eventId || !ready || handledEventIdRef.current === eventId) return;
    let left = false;
    const settle = (finish: () => void) => {
      if (left) return;
      handledEventIdRef.current = eventId;
      finish();
    };
    const fail = (error: unknown) => {
      log.error("Failed to open a linked event:", error);
      if (isEventNotFoundError(error)) {
        toast.error("This event is no longer in your calendar.");
        return;
      }
      const tryAgain = () => {
        handledEventIdRef.current = null;
        setAttempt((count) => count + 1);
      };
      offerRef.current = toast.error("Couldn't open the event", {
        description: "Check your connection and try again.",
        action: { label: "Try again", onClick: tryAgain },
      });
    };
    read(eventId).then(
      (event) => settle(() => present(event)),
      (error: unknown) => settle(() => fail(error)),
    );
    return () => {
      left = true;
    };
  }, [eventId, ready, attempt]);

  // Its Try again would open the event the next link names.
  useEffect(
    () => () => {
      if (offerRef.current !== undefined) toast.dismiss(offerRef.current);
      offerRef.current = undefined;
    },
    [eventId],
  );
}
