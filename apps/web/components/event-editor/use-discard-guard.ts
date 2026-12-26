import { useState } from "react";
import { useEffectEvent as useLatest } from "./use-effect-event";

type EventEditorLeave = "close" | "back" | "view" | { run: () => void };

/** Holds a request to close, go back or do something else until a running save ends, and for the discard confirmation while the form has unsaved changes. */
export function useDiscardGuard(
  { confirms, saving }: { confirms: boolean; saving: boolean },
  leave: (action: EventEditorLeave) => void,
) {
  const [pending, setPending] = useState<EventEditorLeave | null>(null);

  function requestLeave(action: EventEditorLeave) {
    if (confirms || saving) {
      setPending(action);
      return;
    }
    leave(action);
  }

  const cancel = () => setPending(null);

  /** Closes a saved event, then does what was asked for during the save, such as opening another one. */
  const closeSaved = useLatest(() => {
    leave("close");
    setPending(null);
    if (typeof pending === "object") pending?.run();
  });

  return {
    requestLeave,
    cancel,
    closeSaved,
    dialog: {
      open: pending !== null && !saving,
      onOpenChange: cancel,
      onConfirm: () => {
        setPending(null);
        if (pending) {
          leave(pending);
        }
      },
    },
  };
}
