"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Check, ChevronDown, Link2, LoaderCircle, Plus, Search } from "lucide-react";
import {
  BOARD_GAME_GEEK_URL,
  LIST_SEARCH_LABEL,
  isBoardGameGeekLink,
  isListLink,
  listLinkHost,
  listSearchQuery,
  listSearchResultSummary,
  listSectionIcon,
  listSectionOf,
  type ListSearchResult,
  type ListSection,
} from "@workspace/calendar-core";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import { Skeleton } from "@workspace/ui/components/ui/skeleton";
import { MOTION_EASING, moveFrom, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

import { useAddListIdea, useListSearch, type useListIdeas } from "@/hooks/use-lists";

import { BoardGameGeekCredit } from "./board-game-geek-credit";
import { ListPicture } from "./list-tile";
import { SectionGlyph } from "./section-glyph";

type Choice = { type: "result"; result: ListSearchResult } | { type: "link"; url: string };

const ROW_CLASS = "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-2 py-1.5 text-left transition-colors";

function rowState(active: boolean) {
  return active ? "bg-hover" : "hover:bg-hover/60";
}

function Key({ children }: { children: string }) {
  return <kbd className="rounded-md bg-muted px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground">{children}</kbd>;
}

function ResultRow({
  result,
  id,
  active,
  onPick,
}: {
  result: ListSearchResult;
  id: string;
  active: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="option"
      id={id}
      data-row={result.url}
      aria-selected={active}
      tabIndex={-1}
      onClick={onPick}
      className={cn(ROW_CLASS, "shrink-0", rowState(active))}
    >
      {result.image ? (
        <ListPicture src={result.image} className="h-[50px] w-9 shrink-0 rounded-md" />
      ) : (
        <span aria-hidden className="h-[50px] w-9 shrink-0 rounded-md bg-muted" />
      )}
      <span className="min-w-0 flex-1">
        <span title={result.title} className="block truncate text-[14.5px] font-[600] text-foreground">
          {result.title}
        </span>
        <span className="block truncate text-[13px] text-muted-foreground">{listSearchResultSummary(result)}</span>
      </span>
      {active ? (
        <span aria-hidden className="shrink-0 max-md:hidden">
          <Key>↵</Key>
        </span>
      ) : null}
    </button>
  );
}

/** Stand-ins for titles still on their way: two before any site answers, one after. */
function SkeletonRows({ count }: { count: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-1">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} data-row={`skeleton-${row}`} className="flex items-center gap-3 px-2 py-1.5">
          <Skeleton className="h-[50px] w-9 shrink-0 rounded-md" />
          <span className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </span>
        </div>
      ))}
    </div>
  );
}

/** What the typed text offers: one list of matching titles across every site, the section in view's first, or the link. */
function useSearchChoices(text: string, kind: string | null, submitted: boolean) {
  const { results: ordered, sites, searching, message } = useListSearch(text, kind, submitted);
  const value = text.trim();
  const link = isListLink(value) ? value : null;
  const choices: Choice[] = link ? [{ type: "link", url: link }] : ordered.map((result) => ({ type: "result", result }));
  const searched = submitted && !link && listSearchQuery(value) !== null;
  const rows = [...ordered.map((result) => result.url), String(searching)];
  return { value, link, ordered, sites, searched, searching, message, choices, key: `${value}\n${ordered.length}`, rows: rows.join("\n") };
}

type SearchChoices = ReturnType<typeof useSearchChoices>;

function searchStatus({ link, searching, message, ordered }: SearchChoices): string {
  if (link) return "";
  if (searching && ordered.length === 0) return "Searching…";
  if (message) return message;
  if (ordered.length === 0) return "";
  const matches = ordered.length === 1 ? "1 match" : `${ordered.length} matches`;
  return searching ? `${matches}, still searching` : matches;
}

/** A check that pops in where the spinner was once its site has answered. */
function AnsweredMark() {
  const markRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!markRef.current) return;
    const pop = slideFadeIn(markRef.current, { scale: 0.6 }, { duration: 220, easing: MOTION_EASING.overshoot });
    return () => pop?.cancel();
  }, []);
  return (
    <span ref={markRef} aria-hidden className="flex">
      <Check className="size-3 text-accent" />
    </span>
  );
}

/** The sites a search asks, each spinning until it answers, since they can take seconds. */
function SiteChips({ sites }: { sites: SearchChoices["sites"] }) {
  return (
    <ul aria-label="Sites searched" className="flex flex-wrap gap-1.5 px-1 pb-2">
      {sites.map((site) => (
        <li
          key={site.source}
          className={cn(
            "flex h-[26px] items-center gap-1.5 rounded-full bg-muted pr-2.5 pl-2 text-[12px] font-medium transition-colors",
            site.done ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {site.done ? <AnsweredMark /> : <LoaderCircle aria-hidden className="size-3 motion-safe:animate-spin" />}
          {site.label}
          <span className="sr-only">{site.done ? ", answered" : ", searching"}</span>
        </li>
      ))}
    </ul>
  );
}

/** Rows fade in as their site answers and glide when a later answer moves them; rows already there when the list opens stay put. */
function useArrivingRows(list: RefObject<HTMLDivElement | null>, rows: string) {
  const seen = useRef<{ root: HTMLElement | null; tops: Map<string, number> }>({ root: null, tops: new Map() });
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const known = seen.current.root === root;
    const tops = new Map<string, number>();
    for (const row of root.querySelectorAll<HTMLElement>("[data-row]")) {
      const id = row.dataset.row ?? "";
      const from = seen.current.tops.get(id);
      tops.set(id, row.offsetTop);
      if (!known) continue;
      if (from === undefined) slideFadeIn(row, { y: 6 }, { duration: 220 });
      else if (from !== row.offsetTop) moveFrom(row, { y: from - row.offsetTop }, { duration: 260 });
    }
    seen.current = { root, tops };
  }, [list, rows]);
}

type OptionsProps = { view: SearchChoices; active: number; optionId: (index: number) => string; onPick: (index: number) => void };

function LinkOption({ link, active, optionId, onPick }: { link: string } & Omit<OptionsProps, "view">) {
  return (
    <button
      type="button"
      role="option"
      id={optionId(0)}
      aria-selected={active === 0}
      tabIndex={-1}
      onClick={() => onPick(0)}
      className={cn(ROW_CLASS, "min-h-11", rowState(active === 0))}
    >
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
        <Link2 className="size-4 text-muted-foreground" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px] font-[600] text-foreground">Add this link</span>
        <span className="block truncate text-[13px] text-muted-foreground">{listLinkHost(link) ?? link}</span>
      </span>
    </button>
  );
}

function SearchOptions({ view, active, optionId, onPick }: OptionsProps) {
  if (view.link) return <LinkOption link={view.link} active={active} optionId={optionId} onPick={onPick} />;
  return (
    <>
      {view.ordered.map((result, index) => (
        <ResultRow key={result.url} result={result} id={optionId(index)} active={active === index} onPick={() => onPick(index)} />
      ))}
      {view.searching ? <SkeletonRows count={view.ordered.length > 0 ? 1 : 2} /> : null}
      {view.message ? (
        <p aria-hidden className="px-2 pt-1.5 text-[13.5px] text-muted-foreground">
          {view.message}
        </p>
      ) : null}
    </>
  );
}

/** The typed text as an idea of the user's own, pinned under the results so it never scrolls away; its chip picks the section. */
function OwnIdeaBar({
  value,
  target,
  sections,
  picking,
  onPicking,
  onTarget,
  onAdd,
}: {
  value: string;
  target: ListSection;
  sections: readonly ListSection[];
  picking: boolean;
  onPicking: (picking: boolean) => void;
  onTarget: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-1 pt-1">
      <button
        type="button"
        tabIndex={-1}
        onClick={onAdd}
        aria-label={`Add “${value}” to ${target.label}`}
        className={cn(ROW_CLASS, "min-h-11 min-w-0 flex-1 hover:bg-hover/60")}
      >
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Plus className="size-4 text-muted-foreground" />
        </span>
        <span className="flex min-w-0 gap-1 text-[14px] text-foreground">
          Add<b className="min-w-0 truncate font-[600]">“{value}”</b>to
        </span>
      </button>
      {/* Nested in the results popover, so a click inside keeps the search field focused and the results open. */}
      <Popover open={picking} onOpenChange={onPicking} modal={false}>
        <PopoverTrigger asChild>
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Section: ${target.label}`}
            style={getEventColorStyles(target.color)}
            className="event-chip flex h-[30px] max-w-[45%] shrink-0 cursor-pointer items-center gap-1.5 rounded-full pr-2.5 pl-2.5 text-[13px] font-medium max-md:h-11"
          >
            <SectionGlyph icon={listSectionIcon(target)} aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{target.label}</span>
            <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 transition-transform", picking && "rotate-180")} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          className="w-[min(240px,calc(100dvw-2rem))] rounded-[14px] border-border/50 bg-popover p-1.5"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <div role="group" aria-label="Sections" className="flex max-h-[min(50dvh,360px)] flex-col gap-1 overflow-y-auto [scrollbar-width:thin]">
            {sections.map((section) => (
              <button
                key={section.id}
                type="button"
                tabIndex={-1}
                aria-pressed={section.id === target.id}
                onClick={() => onTarget(section.id)}
                className={cn(ROW_CLASS, "min-h-10", section.id === target.id ? "bg-hover" : "hover:bg-hover/60")}
              >
                <span
                  aria-hidden
                  style={getEventColorStyles(section.color)}
                  className="event-chip flex size-7 shrink-0 items-center justify-center rounded-[8px]"
                >
                  <SectionGlyph icon={listSectionIcon(section)} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[14px] text-foreground">{section.label}</span>
                {section.id === target.id ? <Check aria-hidden className="size-4 shrink-0 text-accent" /> : null}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <span aria-hidden className="mr-1 shrink-0 max-md:hidden">
        <Key>⇧↵</Key>
      </span>
    </div>
  );
}

function useSearchNavigation({ view, showing, picking, pick, addOwn, setOpen, setPicking }: {
  view: SearchChoices;
  showing: boolean;
  picking: boolean;
  pick: (index: number) => void;
  addOwn: () => void;
  setOpen: (open: boolean) => void;
  setPicking: (picking: boolean) => void;
}) {
  const [highlight, setHighlight] = useState({ key: "", index: 0 });
  const { value, key, choices } = view;
  const active = highlight.key === key ? highlight.index : 0;
  const move = (step: number) => {
    setOpen(true);
    if (choices.length > 0) setHighlight({ key, index: (active + step + choices.length) % choices.length });
  };

  // Shift Enter, or Enter once a search found nothing, adds the text itself; Enter otherwise waits for a first result unless one is chosen.
  const enter = (shift: boolean) => {
    const waiting = view.searching && choices.length === 0;
    if (view.link) pick(0);
    else if (shift || (!waiting && choices.length === 0)) addOwn();
    else if (!waiting || highlight.key === key) pick(active);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!value) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      enter(event.shiftKey);
    } else if (event.key === "Escape" && showing) {
      event.preventDefault();
      if (picking) setPicking(false);
      else setOpen(false);
    }
  };

  return { active, onKeyDown };
}

/** Lists' private add field, with an explicit catalog search and a bar that adds the text as an idea of the user's own. */
export function ListsSearch({
  lists,
  kind,
  sections,
}: {
  lists: ReturnType<typeof useListIdeas>;
  kind: string | null;
  sections: readonly ListSection[];
}) {
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const add = useAddListIdea(lists);
  const view = useSearchChoices(text, kind, text === submitted);
  const { value, choices } = view;
  const showing = open && value.length > 0 && lists.enabled;
  const optionId = (index: number) => `${listboxId}-${index}`;
  // The bar starts on the section in view until the user picks another.
  const target = listSectionOf(sections, chosen ?? kind ?? "date");
  useArrivingRows(listRef, view.rows);

  const done = () => {
    setSubmitted(null);
    setText("");
    setOpen(false);
    setChosen(null);
    setPicking(false);
  };

  const pick = (index: number) => {
    const choice = choices[index];
    if (!choice) return;
    done();
    if (choice.type === "result") add.addResult(choice.result);
    else add.addLink(choice.url, kind ?? "date");
  };

  const addOwn = () => {
    done();
    add.addTitle(value, target.id);
  };

  const { active, onKeyDown } = useSearchNavigation({ view, showing, picking, pick, addOwn, setOpen, setPicking });

  return (
    <div>
      <Popover open={showing} modal={false} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <div ref={anchorRef} data-field className="flex h-11 items-center gap-2 rounded-[12px] bg-muted pr-1 pl-3">
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <input
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setSubmitted(null);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKeyDown}
              role="combobox"
              aria-label="Write an idea or paste a link"
              aria-keyshortcuts="Shift+Enter"
              aria-autocomplete="list"
              aria-expanded={showing}
              aria-controls={showing ? listboxId : undefined}
              aria-activedescendant={showing && choices[active] ? optionId(active) : undefined}
              autoComplete="off"
              placeholder="Write an idea or paste a link"
              maxLength={2048}
              disabled={!lists.enabled}
              className="h-full min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground placeholder:text-muted-foreground max-md:text-base"
            />
          </div>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-[min(440px,calc(100dvw-2rem))] rounded-[18px] border-border/50 bg-popover p-2"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && anchorRef.current?.contains(event.target)) event.preventDefault();
          }}
        >
          {!view.link && listSearchQuery(value) && text !== submitted ? (
            <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal rounded-lg px-3 text-left text-sm" onClick={() => setSubmitted(text)}>
              {LIST_SEARCH_LABEL}
            </Button>
          ) : null}
          {view.searched ? <SiteChips sites={view.sites} /> : null}
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label="Add an idea"
            className={cn(
              "relative flex max-h-[min(52dvh,440px)] flex-col gap-1 overflow-y-auto overscroll-contain [scrollbar-width:thin] empty:hidden",
              !view.link && "mb-1 border-b border-border/50 pb-1",
            )}
          >
            <SearchOptions view={view} active={active} optionId={optionId} onPick={pick} />
          </div>
          <SearchCredit results={view.ordered} />
          {view.link ? null : (
            <OwnIdeaBar
              value={value}
              target={target}
              sections={sections}
              picking={picking}
              onPicking={setPicking}
              onTarget={(id) => {
                setChosen(id);
                setPicking(false);
              }}
              onAdd={addOwn}
            />
          )}
        </PopoverContent>
      </Popover>
      <p role="status" className="sr-only">
        {showing ? searchStatus(view) : ""}
      </p>
      <p role="status" className="px-1 pt-1.5 text-[13px] text-muted-foreground empty:hidden">
        {addingStatus(add.adding)}
      </p>
    </div>
  );
}

function SearchCredit({ results }: { results: readonly { url: string }[] }) {
  if (!results.some((result) => isBoardGameGeekLink(result.url))) return null;
  return <BoardGameGeekCredit href={BOARD_GAME_GEEK_URL} tabIndex={-1} className="ml-2" />;
}

function addingStatus(adding: string | null): string {
  if (!adding) return "";
  return isListLink(adding) ? "Reading the link…" : `Adding ${adding}…`;
}
