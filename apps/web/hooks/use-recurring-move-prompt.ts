import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getOperationWarningMessages,
  type RecurrenceEditScope,
} from "@workspace/calendar-core";
import type { MoveRecurringCalendarEvent } from "@workspace/ui/components/calendar";
import { toast } from "@workspace/ui/lib/toast";

import {
  findEventInCache,
  type EditRecurringEventInput,
} from "./use-calendar-data";

type ScopeResolver = (scope: RecurrenceEditScope | null) => void;

export function useRecurringMovePrompt(
  editRecurringEvent: (input: EditRecurringEventInput) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const resolverRef = useRef<ScopeResolver | null>(null);
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);

  const settle = (scope: RecurrenceEditScope | null) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPendingTitle(null);
    resolve?.(scope);
  };

  const moveRecurringEvent: MoveRecurringCalendarEvent = async (originalEvent, update) => {
    const event = findEventInCache(queryClient, originalEvent.id);
    if (!event) throw new Error("Event not found");

    resolverRef.current?.(null);
    const scope = await new Promise<RecurrenceEditScope | null>((resolve) => {
      resolverRef.current = resolve;
      setPendingTitle(originalEvent.title);
    });
    if (!scope) return false;

    const moved = await editRecurringEvent({ event, scope, updates: update });
    for (const message of getOperationWarningMessages(moved)) toast.warning(message);
    return true;
  };

  return {
    moveRecurringEvent,
    scopePrompt: {
      open: pendingTitle !== null,
      eventTitle: pendingTitle ?? "",
      onSelect: settle,
      onOpenChange: (open: boolean) => {
        if (!open) settle(null);
      },
    },
  };
}
