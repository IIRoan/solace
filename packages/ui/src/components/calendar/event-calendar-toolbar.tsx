import type { ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Search } from "lucide-react";

import { AppLoadingState } from "@workspace/ui/components/ui/app-loading-state";
import { Button } from "@workspace/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/ui/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { CALENDAR_VIEW_OPTIONS } from "./calendar-view-options";
import { getCalendarViewTitle } from "./calendar-view-title";
import type { CalendarView } from "./types";
import { CALENDAR_VIEW_SHORTCUTS } from "./use-calendar-view-shortcuts";

function ShortcutTooltip({
  children,
  label,
  shortcut,
}: {
  children: ReactNode;
  label: string;
  shortcut: string | null;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut ? <span className="ml-1.5">{shortcut}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}

const ICON_BUTTON_CLASS = "size-[38px] shrink-0 rounded-[10px] text-foreground/85";

export interface CalendarToolbarSearch {
  onPreload?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The search card that drops from the search button, under the toolbar's right edge. */
  content: ReactNode;
}

export function EventCalendarToolbar({
  currentDate,
  eventsLoading,
  loading,
  onNext,
  onPrefetchNext,
  onPrefetchPrevious,
  onPrevious,
  search,
  onToday,
  onViewChange,
  showShortcuts = true,
  timezone,
  view,
  weekStartDay,
}: {
  currentDate: Date;
  eventsLoading?: boolean;
  loading?: boolean;
  onNext: () => void;
  onPrefetchNext?: () => void;
  onPrefetchPrevious?: () => void;
  onPrevious: () => void;
  search?: CalendarToolbarSearch;
  onToday: () => void;
  onViewChange: (view: CalendarView) => void;
  showShortcuts?: boolean;
  timezone: string;
  view: CalendarView;
  weekStartDay: number;
}) {
  const viewLabel = CALENDAR_VIEW_OPTIONS.find(({ value }) => value === view)?.label;

  return (
    <Popover open={search?.open ?? false} onOpenChange={search?.onOpenChange}>
      <div className="@container z-50 shrink-0 bg-card pe-[var(--calendar-room,0px)]">
        <div className="flex h-[70px] items-center gap-1 px-5 @max-2xl:px-3">
          <ShortcutTooltip label="Previous" shortcut={showShortcuts ? "K" : null}>
            <Button
              variant="ghost"
              size="icon"
              className={ICON_BUTTON_CLASS}
              onClick={onPrevious}
              onMouseEnter={onPrefetchPrevious}
              aria-label="Previous"
              disabled={loading}
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Button>
          </ShortcutTooltip>
          <ShortcutTooltip label="Next" shortcut={showShortcuts ? "J" : null}>
            <Button
              variant="ghost"
              size="icon"
              className={ICON_BUTTON_CLASS}
              onClick={onNext}
              onMouseEnter={onPrefetchNext}
              aria-label="Next"
              disabled={loading}
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </Button>
          </ShortcutTooltip>
          <h2 className="ml-2 min-w-0 truncate text-[21px] leading-7 font-semibold tabular-nums @max-2xl:text-base">
            {getCalendarViewTitle({ currentDate, timezone, view, weekStartDay })}
          </h2>
          {eventsLoading && (
            <AppLoadingState
              variant="inline-icon"
              size="sm"
              className="ml-2 shrink-0"
            />
          )}
          <output className="sr-only">
            {eventsLoading ? "Loading events…" : ""}
          </output>
          <div className="flex-1" />
          {/* One group, so it glides as a unit when the event panel opens beside the calendar; the search card lines up with its right edge. */}
          <PopoverAnchor asChild>
            <div className="flex shrink-0 items-center gap-1">
              {search ? (
                <ShortcutTooltip label="Search" shortcut={showShortcuts ? "/" : null}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className={cn(ICON_BUTTON_CLASS, "mr-2 @max-2xl:mr-0")}
                      onPointerEnter={search.onPreload}
                      onFocus={search.onPreload}
                      aria-label="Search"
                    >
                      <Search className="size-[19px]" aria-hidden="true" />
                    </Button>
                  </PopoverTrigger>
                </ShortcutTooltip>
              ) : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    disabled={loading}
                    aria-label={`View, ${viewLabel}`}
                    className="hidden h-[38px] shrink-0 gap-1 rounded-[10px] px-2.5 text-[13px] font-medium @max-[640px]:flex"
                  >
                    {viewLabel}
                    <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup value={view}>
                    {CALENDAR_VIEW_OPTIONS.map(({ value, label }) => (
                      <DropdownMenuRadioItem key={value} value={value} onSelect={() => onViewChange(value)}>
                        {label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <div className="flex shrink-0 gap-1 @max-[640px]:hidden">
                {CALENDAR_VIEW_OPTIONS.map(({ value, label }) => {
                  const active = view === value;
                  return (
                    <ShortcutTooltip
                      key={value}
                      label={label}
                      shortcut={showShortcuts ? CALENDAR_VIEW_SHORTCUTS[value] : null}
                    >
                      <button
                        type="button"
                        aria-pressed={active}
                        disabled={loading}
                        onClick={() => onViewChange(value)}
                        className={cn(
                          "flex h-9 cursor-pointer items-center rounded-[10px] px-[13px] text-[14.5px] font-medium whitespace-nowrap transition-colors duration-150 @max-3xl:px-2 @max-3xl:text-[13px]",
                          "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          "disabled:pointer-events-none disabled:opacity-50",
                          active
                            ? "bg-muted text-foreground"
                            : "text-foreground/80 hover:bg-hover/60 hover:text-foreground",
                        )}
                      >
                        {label}
                      </button>
                    </ShortcutTooltip>
                  );
                })}
              </div>
              <ShortcutTooltip label="Today" shortcut={showShortcuts ? "N" : null}>
                <Button
                  variant="ghost"
                  onClick={onToday}
                  disabled={loading}
                  className="ml-2 h-[38px] rounded-[10px] bg-muted px-[15px] text-[14.5px] font-medium hover:bg-muted/70 @max-3xl:ml-1 @max-3xl:px-2.5 @max-3xl:text-[13px]"
                >
                  Today
                </Button>
              </ShortcutTooltip>
            </div>
          </PopoverAnchor>
        </div>
      </div>
      {search ? (
        <PopoverContent
          align="end"
          sideOffset={8}
          aria-label="Search"
          // Clicks outside and Escape still close it; focus leaving does not, so a dialog the card raises can take focus.
          onFocusOutside={(event) => event.preventDefault()}
          className="flex max-h-[min(640px,var(--radix-popover-content-available-height))] w-[600px] max-w-[calc(100dvw-2rem)] flex-col overflow-hidden rounded-sheet border-0 p-0 shadow-xl ring-1 ring-border"
        >
          {search.content}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
