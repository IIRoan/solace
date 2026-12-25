"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { LIST_STAGES, findListIdeas, groupListIdeas, type ListIdea, type ListSection } from "@workspace/calendar-core";
import { isShortcutBlocked } from "@workspace/ui/components/calendar/use-calendar-view-shortcuts";
import { Button } from "@workspace/ui/components/ui/button";

import { useSettings } from "@/hooks/use-settings";

import { ListTile } from "./list-tile";
import { ListTileMenu, type TileActions } from "./list-tile-menu";
import { useTileGlide } from "./use-board-drag";

export type BoardSearch = ReturnType<typeof useBoardSearch>;

function find(ideas: readonly ListIdea[], kind: string | null, sections: readonly ListSection[], query: string) {
  if (!query) return [];
  const groups = groupListIdeas(ideas, kind, sections);
  return findListIdeas(LIST_STAGES.flatMap((stage) => groups[stage]), query);
}

/** The board searching its own ideas on this device, hidden stages included; tiles glide to where each search puts them. */
export function useBoardSearch(ideas: readonly ListIdea[], kind: string | null, sections: readonly ListSection[], areaRef: RefObject<HTMLElement | null>) {
  const [text, setText] = useState<string | null>(null);
  const query = text?.trim() ?? "";
  const capture = useTileGlide(areaRef, query, null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const change = (next: string | null) => {
    if ((next?.trim() ?? "") !== query) {
      capture();
      areaRef.current?.scrollTo({ top: 0 });
    }
    setText(next);
  };
  const { settings } = useSettings();
  const shortcuts = settings?.keyboardShortcuts !== false;
  const onSlash = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "/" || isShortcutBlocked(event)) return;
    event.preventDefault();
    if (text === null) change("");
    else inputRef.current?.focus();
  });
  useEffect(() => {
    if (!shortcuts) return;
    const listener = (event: KeyboardEvent) => onSlash(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [shortcuts]);
  const found = find(ideas, kind, sections, query);
  return {
    text,
    query,
    found,
    elsewhere: kind && found.length === 0 ? find(ideas, null, sections, query).length : 0,
    change,
    close: () => {
      change(null);
      buttonRef.current?.focus();
    },
    focusFirst: () => areaRef.current?.querySelector<HTMLElement>("[data-idea-id] button")?.focus(),
    inputRef,
    buttonRef,
    shortcuts,
  };
}

/** The board's title turned into its search field. */
export function BoardSearchField({ search, label }: { search: BoardSearch; label: string }) {
  const { inputRef, query, found } = search;
  useLayoutEffect(() => {
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    // On phones the board starts halfway down the page, where the keyboard would cover what is found.
    input?.closest("section")?.scrollIntoView({ block: "start" });
  }, [inputRef]);
  return (
    <>
      <input
        ref={inputRef}
        type="text"
        data-large-text
        enterKeyHint="search"
        aria-label={label}
        placeholder={label}
        value={search.text ?? ""}
        onChange={(event) => search.change(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") search.close();
          else if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            search.focusFirst();
          }
        }}
        onBlur={() => {
          if (!query) search.change(null);
        }}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-[26px] leading-8 font-[650] text-foreground caret-accent placeholder:text-muted-foreground focus-visible:outline-none"
      />
      <span role="status" className={found.length > 0 ? "text-[14px] text-muted-foreground tabular-nums" : "sr-only"}>
        {query ? (found.length === 1 ? "1 idea" : `${found.length} ideas`) : ""}
      </span>
    </>
  );
}

/** One button in one place, so opening and closing the search never moves the focus or the pointer's target. */
export function BoardSearchButton({ search, label }: { search: BoardSearch; label: string }) {
  const { buttonRef } = search;
  const open = search.text !== null;
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="ghost"
      size="icon"
      aria-label={open ? "Close search" : label}
      aria-keyshortcuts={!open && search.shortcuts ? "/" : undefined}
      // The field keeps its focus until the click, or its blur would close the search and the click open it again.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => (open ? search.close() : search.change(""))}
      className="size-[38px] shrink-0 self-center rounded-[10px] text-foreground/85 max-md:size-11"
    >
      {open ? <X aria-hidden className="size-[19px]" /> : <Search aria-hidden className="size-[19px]" />}
    </Button>
  );
}

/** The ideas found, gathered from their stages into one mosaic that starts at the closest name. */
export function FoundIdeas({
  search,
  sectionLabel,
  sections,
  selectedId,
  actions,
  onShowAll,
}: {
  search: BoardSearch;
  sectionLabel: string | null;
  sections: readonly ListSection[];
  selectedId: string | null;
  actions: TileActions;
  onShowAll: () => void;
}) {
  const { query, found, elsewhere } = search;
  if (found.length === 0) {
    return (
      <p className="pt-1 text-[14px] text-muted-foreground">
        Nothing in {sectionLabel ?? "your lists"} matches “{query}”.{" "}
        {elsewhere > 0 ? (
          <button type="button" onClick={onShowAll} className="cursor-pointer rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            Show {elsewhere === 1 ? "1 idea" : `${elsewhere} ideas`} in your other lists
          </button>
        ) : null}
      </p>
    );
  }
  return (
    <ul aria-label="Found ideas" className="columns-[168px] gap-2 pt-1 max-md:columns-[140px]">
      {found.map((idea) => (
        <li key={idea.id} data-idea-id={idea.id} className="mb-2 break-inside-avoid">
          <ListTileMenu idea={idea} save={(content) => actions.onSave(idea.id, content)} onOpen={actions.onOpen} onDelete={actions.onDelete}>
            <div>
              <ListTile idea={idea} sections={sections} selected={idea.id === selectedId} query={query} onOpen={actions.onOpen} />
            </div>
          </ListTileMenu>
        </li>
      ))}
    </ul>
  );
}
