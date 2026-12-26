import { useState } from "react";
import { useEffectEvent as useLatest } from "./use-effect-event";

type EventEditorLeave = "close" | "back" | "view" | { run: () => void };

/** Holds a request to close, go back or do something else until a running save ends, and for the discard confirmation while the form has unsaved changes. */
export function useDiscardGuard(
  { confirms, saving }: { confirms: boolean; saving: boolean },
  leave: (action: EventEditorLeave) => void,
) {
  const [held, setHeld] = useState<{ action: EventEditorLeave; asks: boolean } | null>(null);

  function requestLeave(action: EventEditorLeave) {
    if (confirms || saving) {
      // Offline, or when asked again, a save can take too long to wait for.
      setHeld({ action, asks: held !== null || !navigator.onLine });
      return;
    }
    leave(action);
  }

  const cancel = () => setHeld(null);

  /** Closes a saved event, then does what was asked for during the save, such as opening another one. */
  const closeSaved = useLatest(() => {
    leave("close");
    setHeld(null);
    if (typeof held?.action === "object") held.action.run();
  });

  return {
    requestLeave,
    cancel,
    closeSaved,
    dialog: {
      open: held !== null && (held.asks || !saving),
      onOpenChange: cancel,
      onConfirm: () => {
        setHeld(null);
        if (held) {
          leave(held.action);
        }
      },
    },
  };
}
