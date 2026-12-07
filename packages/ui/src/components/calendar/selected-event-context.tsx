"use client";

import { createContext, use } from "react";

const SelectedEventContext = createContext<string | null>(null);

/** The id of the event open in the side sheet, so its blocks can show it. */
export const SelectedEventProvider = SelectedEventContext.Provider;

export function useIsSelectedEvent(eventId: string): boolean {
  return use(SelectedEventContext) === eventId && eventId !== "";
}
