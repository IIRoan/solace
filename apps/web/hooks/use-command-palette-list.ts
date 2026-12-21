"use client";

import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";

export type PaletteListItem = {
  id: string;
  label: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  keywords?: readonly string[];
  badge?: string | number;
};

type UseCommandPaletteListOptions<T extends PaletteListItem> = {
  items: T[];
  /** What the search field looks through, which may include pages the list nests under others. */
  searchItems: T[];
  open: boolean;
  /** The menu shows its list, not one of its pages. */
  atList: boolean;
  openItem: (item: T) => void;
  showList: () => void;
  /** The list has a sheet beside it, which shows the highlighted page instead of opening it. */
  beside: boolean;
  /** Optional initial item id to highlight when the list opens. */
  initialSelectedId?: string;
};

export type UseCommandPaletteListResult<T extends PaletteListItem = PaletteListItem> = {
  items: T[];
  query: string;
  selectedIndex: number;
  highlighted: T | undefined;
  inputRef: RefObject<HTMLInputElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
  detailRef: RefObject<HTMLElement | null>;
  search: (query: string) => void;
  highlight: (index: number) => void;
  selectItem: (item: T) => void;
  onEscape: (event: KeyboardEvent) => void;
  onListKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
};

/** Pages whose name, summary or keywords hold every word of the query, those named by it first. */
export function searchSettingsPages<T extends PaletteListItem>(items: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const named = (item: T) => words.every((word) => item.label.toLowerCase().includes(word));
  return items
    .filter((item) => {
      const text = [item.label, item.description, ...(item.keywords ?? [])].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => Number(named(b)) - Number(named(a)));
}

/** A settings menu's pages and its search field, walked with the arrow keys while the field holds focus. */
export function useCommandPaletteList<T extends PaletteListItem>({
  items: allItems,
  searchItems,
  open,
  atList,
  openItem,
  showList,
  beside,
  initialSelectedId,
}: UseCommandPaletteListOptions<T>): UseCommandPaletteListResult<T> {
  const initialIndex = initialSelectedId
    ? Math.max(
        0,
        allItems.findIndex((item) => item.id === initialSelectedId),
      )
    : 0;
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(initialIndex);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const items = query.trim() ? searchSettingsPages(searchItems, query) : allItems;
  const highlighted = items[selectedIndex];
  const [wasBeside, setWasBeside] = useState(beside);
  if (wasBeside !== beside) {
    setWasBeside(beside);
    // Promote the desktop preview before a narrow layout can unmount its editor.
    if (!beside && open && atList && highlighted) openItem(highlighted);
  }

  useEffect(() => {
    if (!open) return;
    const frameId = requestAnimationFrame(() => {
      setQuery("");
      setSelectedIndex(initialIndex);
    });
    return () => cancelAnimationFrame(frameId);
  }, [initialIndex, open]);

  useEffect(() => {
    if (!open || !atList) return;
    const frameId = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frameId);
  }, [open, atList]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const selectItem = (item: T) => {
    if (beside) {
      detailRef.current?.focus();
      return;
    }
    openItem(item);
  };

  const highlight = (index: number) => {
    setSelectedIndex(index);
    // A page opened on the sheet beside the list gives way when the list moves.
    if (!atList) showList();
  };

  const search = (value: string) => {
    setQuery(value);
    highlight(0);
  };

  const onEscape = (event: KeyboardEvent) => {
    const target = event.target;
    const editing = target instanceof HTMLElement &&
      target !== inputRef.current &&
      (target.isContentEditable || target.matches("input, textarea, select"));
    if (event.isComposing || editing) {
      event.preventDefault();
    } else if (query && atList) {
      event.preventDefault();
      search("");
      inputRef.current?.focus();
    }
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      highlight((selectedIndex + step + items.length) % items.length);
      return;
    }
    if (event.key === "Enter" && highlighted) {
      event.preventDefault();
      selectItem(highlighted);
    }
  };

  return {
    items,
    query,
    selectedIndex,
    highlighted,
    inputRef,
    listRef,
    detailRef,
    search,
    highlight,
    selectItem,
    onEscape,
    onListKeyDown,
  };
}
