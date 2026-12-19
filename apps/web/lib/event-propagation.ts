import type { SyntheticEvent } from "react";

type EventWithStopPropagation =
  | Pick<SyntheticEvent, "stopPropagation">
  | { stopPropagation: () => void };

export function stopEventPropagation(event: EventWithStopPropagation) {
  event.stopPropagation();
}
