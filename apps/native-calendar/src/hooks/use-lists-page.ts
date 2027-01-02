import { useCallback, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";
import type { CalendarScreenMode } from "@/components/calendar/CalendarBottomChrome";
import { LISTS_SEARCH_PAGE, LISTS_SETTINGS_PAGE, listIdeaPage } from "@/lib/lists-sheet";
import { useNativeListsEnabled } from "./use-lists";

/** The calendar screen's Lists page: whether it is shown, its section filter, the bottom bar's add text, the cat, and the drawer ideas, search and settings open in. */
export function useListsPage() {
  const enabled = useNativeListsEnabled();
  const [mode, setMode] = useState<CalendarScreenMode>("calendar");
  const [text, setText] = useState("");
  const inputRef = useRef<TextInputInstance>(null);
  // Each opening starts the drawer's page stack afresh at its root page.
  const [sheet, setSheet] = useState({ root: LISTS_SETTINGS_PAGE, count: 0, open: false });
  const open = useCallback((root: string) => setSheet((current) => ({ root, count: current.count + 1, open: true })), []);
  const [section, setSection] = useState<string | null>(null);
  const [cat, setCat] = useState({ count: 0, awake: false });
  const openIdea = useCallback((id: string) => open(listIdeaPage(id)), [open]);
  const clearText = useCallback(() => setText(""), []);
  return {
    enabled,
    shown: enabled && mode === "lists",
    setMode,
    text,
    setText,
    inputRef,
    sheet,
    openIdea,
    section,
    setSection,
    cat,
    wakeCat: () => setCat((current) => ({ count: current.count + 1, awake: true })),
    sendCatToSleep: () => setCat((current) => ({ ...current, awake: false })),
    clearText,
    openSearch: () => open(LISTS_SEARCH_PAGE),
    openSettings: () => open(LISTS_SETTINGS_PAGE),
    closeSheet: () => setSheet((current) => ({ ...current, open: false })),
  };
}

export type ListsPageState = ReturnType<typeof useListsPage>;
