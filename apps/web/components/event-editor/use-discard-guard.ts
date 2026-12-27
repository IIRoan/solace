import { useState } from "react";
import { useEffectEvent as useLatest } from "./use-effect-event";

type EventEditorLeave = "close" | "back" | "view" | { run: () => void };

/** Holds a request to close, go back or do something else until a running save ends, and for the discard confirmation while the form has unsaved changes. */
export function useDiscardGuard(
  { confirms, open, saving }: { confirms: boolean; open: boolean; saving: boolean },
  leave: (action: EventEditorLeave) => void,
  discard: () => void,
) {
  const [held, setHeld] = useState<{ action: EventEditorLeave; asks: boolean } | null>(null);
  // An editor that closed meanwhile, because its event was deleted, has nothing left to ask.
  if (!open && held) setHeld(null);

  function requestLeave(action: EventEditorLeave) {
    if (open && (confirms || saving)) {
      // Asked again, a save may be taking too long to wait for; a double click on another event asks once.
      setHeld({ action, asks: held !== null && !(typeof held.action === "object" && typeof action === "object") });
      return;
    }
    leave(action);
  }

  const cancel = () => setHeld(null);

  /** Closes an event that is saved or left to its save, then does what was asked for, such as opening another one. */
  function closeThenRun() {
    leave("close");
    setHeld(null);
    if (typeof held?.action === "object") held.action.run();
  }
  const closeSaved = useLatest(closeThenRun);

  return {
    requestLeave,
    cancel,
    closeSaved,
    dialog: {
      open: held !== null && (held.asks || !saving),
      onOpenChange: cancel,
      onConfirm: () => {
        discard();
        // What was asked for may not open anything here, like a link to this page.
        if (saving || typeof held?.action === "object") {
          closeThenRun();
          return;
        }
        setHeld(null);
        if (held) leave(held.action);
      },
    },
  };
}
