"use client";

import { useEffect, useId, useRef } from "react";
import { Mail, Repeat, Search, X } from "lucide-react";
import {
  CALENDAR_SEARCH_OPERATOR_HINT,
  formatClockTimeRange,
  resolveTimeFormat,
  type TimeFormat,
} from "@workspace/calendar-core";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "@workspace/ui/components/ui/drawer";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";
import { useShortcutLabel } from "@workspace/ui/hooks";
import { cn } from "@workspace/ui/lib/utils";
import {
  useCalendarSearch,
  type CalendarSearchEventRow,
  type CalendarSearchMailRow,
} from "@/hooks/use-calendar-search";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { PrivateSearchIndexPrompt } from "./command-palette/private-search-index-prompt";
import { formatMessageDate } from "./mail/mail-helpers";

const ROW_CLASS =
  "flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring";

function rowStateClass(selected: boolean) {
  return selected ? "bg-hover" : "hover:bg-hover/60";
}

function GroupLabel({ children }: { children: string }) {
  return (
    <div aria-hidden className="px-3 pt-3 pb-1.5 text-[12.5px] font-medium text-muted-foreground">
      {children}
    </div>
  );
}

function EventRow({
  row,
  selected,
  optionId,
  timezone,
  timeFormat,
  onOpen,
}: {
  row: CalendarSearchEventRow;
  selected: boolean;
  optionId: string;
  timezone: string;
  timeFormat: TimeFormat;
  onOpen: (row: CalendarSearchEventRow) => void;
}) {
  const { event } = row.result;
  return (
    <button
      type="button"
      role="option"
      id={optionId}
      aria-selected={selected}
      tabIndex={-1}
      data-index={row.index}
      onClick={() => onOpen(row)}
      className={cn(ROW_CLASS, "min-h-10 py-2 max-md:min-h-11", rowStateClass(selected))}
    >
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-[3px]"
        style={{ background: getColorSwatchValue(event.color ?? "blue") }}
      />
      <span className="min-w-0 truncate text-[14.5px] font-medium text-foreground">
        {event.title || "(No title)"}
      </span>
      {event.location ? (
        <span className="min-w-0 truncate text-[13.5px] text-muted-foreground max-sm:hidden">
          {event.location}
        </span>
      ) : null}
      {event.recurrence ? (
        <>
          <Repeat aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="sr-only">, repeats</span>
        </>
      ) : null}
      <span className="ml-auto shrink-0 pl-3 text-[13.5px] text-muted-foreground tabular-nums">
        {event.allDay ? "All day" : formatClockTimeRange(row.start, row.end, timezone, timeFormat)}
      </span>
    </button>
  );
}

function MailRow({
  row,
  selected,
  optionId,
  onOpen,
}: {
  row: CalendarSearchMailRow;
  selected: boolean;
  optionId: string;
  onOpen: (row: CalendarSearchMailRow) => void;
}) {
  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();
  const { result } = row;
  return (
    <button
      type="button"
      role="option"
      id={optionId}
      aria-selected={selected}
      tabIndex={-1}
      data-index={row.index}
      onClick={() => onOpen(row)}
      className={cn(ROW_CLASS, "min-h-9 py-1.5 text-muted-foreground max-md:min-h-11", rowStateClass(selected))}
    >
      <Mail aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate text-[13.5px] text-foreground">{result.title || "(No subject)"}</span>
      {result.from ? (
        <span className="min-w-0 truncate text-[12.5px] max-sm:hidden">{result.from}</span>
      ) : null}
      <span className="ml-auto shrink-0 pl-3 text-[12.5px]">
        {formatMessageDate(result.timestamp, timeFormat, settings?.timezone)}
      </span>
    </button>
  );
}

function SearchMessage({ searching, loading, query }: { searching: boolean; loading: boolean; query: string }) {
  if (!searching) {
    return (
      <div className="px-5 pb-5 text-[13.5px] leading-relaxed text-muted-foreground">
        <p>Finds events by title, place and notes, then mail that matches.</p>
        <p className="mt-1 text-[12.5px]">{CALENDAR_SEARCH_OPERATOR_HINT}</p>
      </div>
    );
  }
  return (
    <p className="px-5 pb-5 text-[13.5px] text-muted-foreground">
      {loading ? "Searching…" : `No events or mail match “${query.trim()}”`}
    </p>
  );
}

/** What the search card holds, under the toolbar on wide windows and in a drawer on phones. */
export function CalendarSearchCard({ onClose }: { onClose: () => void }) {
  const search = useCalendarSearch({ onClose });
  const { settings } = useSettings();
  const timeFormat = resolveTimeFormat(settings?.timeFormat);
  const showDayShortcut = useShortcutLabel("↵");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const idPrefix = useId();
  const listboxId = `${idPrefix}-results`;
  const optionId = (index: number) => `${idPrefix}-option-${index}`;
  const firstPastKey = search.days.find((day) => day.past)?.key;
  const status = !search.searching
    ? ""
    : search.rowCount === 0
      ? search.loading
        ? "Searching…"
        : "No results"
      : search.rowCount === 1
        ? "1 result"
        : `${search.rowCount} results`;

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${search.selectedIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [search.selectedIndex]);

  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-3 px-5">
        <Search aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search events and mail"
          aria-autocomplete="list"
          aria-expanded={search.rowCount > 0}
          aria-controls={listboxId}
          aria-activedescendant={search.rowCount > 0 ? optionId(search.selectedIndex) : undefined}
          placeholder="Search events and mail"
          value={search.query}
          onChange={(event) => search.setQuery(event.target.value)}
          onKeyDown={search.onKeyDown}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 border-0 bg-transparent text-[17px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
        />
        {search.query ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Clear search"
            className="size-8 rounded-lg text-muted-foreground"
            onClick={() => {
              search.setQuery("");
              inputRef.current?.focus();
            }}
          >
            <X aria-hidden className="size-4" />
          </Button>
        ) : (
          <kbd className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground max-md:hidden">esc</kbd>
        )}
      </div>
      <p role="status" className="sr-only">
        {status}
      </p>
      {search.rowCount > 0 ? (
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Results"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2 [scrollbar-width:thin]"
        >
          {search.days.map((day) => {
            const label = day.key === firstPastKey ? `Past · ${day.label}` : day.label;
            return (
              <div key={day.key} role="group" aria-label={label}>
                <GroupLabel>{label}</GroupLabel>
                <div className="flex flex-col gap-1">
                  {day.rows.map((row) => (
                    <EventRow
                      key={`${row.result.id}:${row.start.getTime()}`}
                      row={row}
                      selected={row.index === search.selectedIndex}
                      optionId={optionId(row.index)}
                      timezone={search.timezone}
                      timeFormat={timeFormat}
                      onOpen={(opened) => search.openEvent(opened, true)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
          {search.mail.length > 0 ? (
            <div role="group" aria-label="Mail">
              <GroupLabel>Mail</GroupLabel>
              <div className="flex flex-col gap-1">
                {search.mail.map((row) => (
                  <MailRow
                    key={row.result.id}
                    row={row}
                    selected={row.index === search.selectedIndex}
                    optionId={optionId(row.index)}
                    onOpen={search.openMail}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <SearchMessage searching={search.searching} loading={search.loading} query={search.debouncedQuery} />
      )}
      {search.rowCount > 0 ? (
        <div className="flex shrink-0 gap-4 px-5 pt-2 pb-3.5 text-xs text-muted-foreground max-md:hidden">
          <span>↑↓ move</span>
          <span>↵ open</span>
          <span>{showDayShortcut} show the day</span>
        </div>
      ) : null}
      <PrivateSearchIndexPrompt open query={search.debouncedQuery} />
    </>
  );
}

/** The same search on phones, where the toolbar has no room for a card. */
export function CalendarSearchDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
      <DrawerContent
        responsive
        responsiveHeight="90svh"
        aria-describedby={undefined}
        className="flex flex-col overflow-hidden border-border/50 bg-popover p-0"
      >
        <VisuallyHidden>
          <DrawerTitle>Search</DrawerTitle>
        </VisuallyHidden>
        <CalendarSearchCard onClose={() => onOpenChange(false)} />
      </DrawerContent>
    </Drawer>
  );
}
