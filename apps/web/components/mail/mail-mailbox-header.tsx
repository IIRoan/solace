"use client";

import { useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactElement, type ReactNode, type Ref } from "react";
import { ChevronDown, ListFilter, RefreshCw, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import { SimpleTooltip, Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/ui/tooltip";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";
import { Dropdown, DropdownDivider, DropdownItem, DropdownSection, Icon } from "@workspace/ui/solace";
import {
  MAIL_LIST_VIEW_FILTERS,
  type MailListViewFilter,
} from "./mail-app-list-chrome-state";

const ICON_BUTTON_CLASS =
  "flex size-[38px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-[var(--icon-secondary)] transition-colors hover:bg-hover hover:text-foreground data-[state=open]:bg-hover max-md:size-11";

export interface MailMailboxHeaderProps {
  title: string;
  unreadCount: number;
  /** Wraps the title button in the mailbox menu. */
  renderMailboxMenu: (trigger: ReactElement) => ReactNode;
  filter: {
    value: MailListViewFilter;
    onChange: (value: MailListViewFilter) => void;
  };
  searchInputRef: Ref<HTMLInputElement | null>;
  search: {
    value: string;
    busy: boolean;
    /** Announces the "/" shortcut to assistive tech when the mail shortcuts are on. */
    shortcutHint: boolean;
    onFocus: () => void;
    onChange: (value: string) => void;
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
    onClear: () => void;
  };
  /** The Filters button at the end of the field, and the picker it opens under the field. */
  filters: {
    count: number;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    picker: ReactNode;
  };
  refresh: { spinning: boolean; disabled: boolean; onClick: () => void };
  emptyFolder?: { label: string; onClick: () => void };
  onMarkAllRead?: () => void;
}

export function MailMailboxHeader({
  title,
  unreadCount,
  renderMailboxMenu,
  filter,
  searchInputRef,
  search,
  filters,
  refresh,
  emptyFolder,
  onMarkAllRead,
}: MailMailboxHeaderProps) {
  return (
    <div className="@container flex shrink-0 flex-col">
      <div className="flex h-11 items-center pr-1 pl-3.5 max-md:h-12">
        <MailboxTitle title={title} unreadCount={unreadCount} renderMailboxMenu={renderMailboxMenu} />
        <SimpleTooltip content="Refresh">
          <button
            type="button"
            data-test="mailbox-refresh"
            aria-label="Refresh"
            aria-busy={refresh.spinning}
            disabled={refresh.disabled}
            onClick={refresh.onClick}
            className={cn(ICON_BUTTON_CLASS, "disabled:cursor-default disabled:opacity-60")}
          >
            <RefreshCw aria-hidden className={cn("size-[17px]", refresh.spinning && "motion-safe:animate-spin")} />
          </button>
        </SimpleTooltip>
        <MailboxFilterMenu
          filter={filter}
          unreadCount={unreadCount}
          refresh={refresh}
          emptyFolder={emptyFolder}
          onMarkAllRead={onMarkAllRead}
        />
      </div>
      <MailboxSearchField title={title} search={search} searchInputRef={searchInputRef} filters={filters} />
    </div>
  );
}

function MailboxTitle({
  title,
  unreadCount,
  renderMailboxMenu,
}: Pick<MailMailboxHeaderProps, "title" | "unreadCount" | "renderMailboxMenu">) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The folder or label name crossfades when it changes; the buttons beside it stay put.
  useLayoutEffect(() => {
    const heading = titleRef.current;
    if (!heading) return;
    const enter = slideFadeIn(heading, null, { duration: 180, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, [title]);
  return (
    <h1 ref={titleRef} className="flex min-w-0 flex-1">
      {renderMailboxMenu(
        <button
          type="button"
          data-test="mailbox-menu"
          className="-ml-2.5 flex h-[38px] min-w-0 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-[15.5px] font-[550] text-foreground transition-colors hover:bg-hover data-[state=open]:bg-hover max-md:h-11"
        >
          <span className="truncate">{title}</span>
          {unreadCount > 0 ? (
            <span className="font-[650] text-accent tabular-nums">
              {unreadCount.toLocaleString()}
              <span className="sr-only"> unread</span>
            </span>
          ) : null}
          <span className="sr-only">, change mailbox</span>
          <ChevronDown aria-hidden className="size-[17px] shrink-0 text-muted-foreground" />
        </button>,
      )}
    </h1>
  );
}

/** Always under the title: the query, its progress, the filters, and a clear button once there is something to clear. */
function MailboxSearchField({
  title,
  search,
  searchInputRef,
  filters,
}: Pick<MailMailboxHeaderProps, "title" | "search" | "searchInputRef" | "filters">) {
  const clearable = search.value !== "" || filters.count > 0;
  return (
    <Popover open={filters.open} onOpenChange={filters.onOpenChange}>
      <PopoverAnchor asChild>
        <div data-field className="flex h-[38px] min-w-0 items-center gap-2 rounded-[10px] bg-muted pr-1 pl-3.5 max-md:h-11">
          <Search aria-hidden size={16} strokeWidth={2} className="shrink-0 text-[var(--icon-tertiary)]" />
          <input
            ref={searchInputRef}
            type="search"
            data-test="mailbox-search"
            value={search.value}
            onFocus={search.onFocus}
            onChange={(event) => search.onChange(event.target.value)}
            onKeyDown={search.onKeyDown}
            aria-label="Search messages"
            aria-keyshortcuts={search.shortcutHint ? "/" : undefined}
            placeholder={`Search ${title}`}
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground shadow-none placeholder:text-muted-foreground max-md:text-base [&::-webkit-search-cancel-button]:appearance-none"
          />
          {search.busy ? (
            <RotateCcw aria-hidden size={13} strokeWidth={2} className="shrink-0 animate-spin text-[var(--icon-tertiary)]" />
          ) : null}
          <FiltersButton count={filters.count} />
          {clearable ? (
            <button
              type="button"
              onClick={search.onClear}
              className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--icon-secondary)] transition-colors hover:bg-[var(--bg-overlay-tertiary)] hover:text-foreground max-md:size-11"
              aria-label="Clear search"
            >
              <X aria-hidden size={16} strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="flex max-h-[min(30rem,calc(100dvh-10rem))] w-[var(--radix-popover-trigger-width)] min-w-[17rem] flex-col rounded-xl p-1.5"
      >
        {filters.picker}
      </PopoverContent>
    </Popover>
  );
}

function FiltersButton({ count }: { count: number }) {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        data-test="mailbox-filters"
        aria-label={count > 0 ? `Filters, ${count} on` : "Filters"}
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-overlay-secondary)] hover:text-foreground data-[state=open]:bg-background data-[state=open]:text-foreground max-md:h-11"
      >
        <SlidersHorizontal aria-hidden className="size-3.5 shrink-0" strokeWidth={2.25} />
        <span aria-hidden className="@max-[340px]:hidden">
          Filters
        </span>
        {count > 0 ? (
          <span
            aria-hidden
            className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[11px] font-semibold text-accent-foreground tabular-nums"
          >
            {count}
          </span>
        ) : null}
      </button>
    </PopoverTrigger>
  );
}

function FilterTrigger({ label, ...props }: { label: string | null } & ComponentProps<"button">) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-test="mailbox-filter"
          aria-label={label ? `Filter and actions, showing ${label}` : "Filter and actions"}
          {...props}
          className={cn(
            ICON_BUTTON_CLASS,
            label && "w-auto gap-2 px-2.5 text-[14.5px] font-medium text-accent hover:text-accent max-md:w-auto max-md:min-w-11 @max-[350px]:bg-hover",
          )}
        >
          <ListFilter aria-hidden className="size-[18px]" />
          {label && <span className="@max-[350px]:hidden">{label}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label ? `Showing ${label}` : "Filter and actions"}</TooltipContent>
    </Tooltip>
  );
}

/** Which messages show, and the actions on the whole mailbox; reachable while searching, since the filters narrow results too. */
function MailboxFilterMenu({
  filter,
  unreadCount,
  refresh,
  emptyFolder,
  onMarkAllRead,
}: Pick<MailMailboxHeaderProps, "filter" | "unreadCount" | "refresh" | "emptyFolder" | "onMarkAllRead">) {
  const active = MAIL_LIST_VIEW_FILTERS.find((option) => option.value === filter.value);
  return (
    <Dropdown
      width={224}
      trigger={<FilterTrigger label={filter.value === "all" ? null : (active?.label ?? null)} />}
    >
      <DropdownSection label="Show">
        {MAIL_LIST_VIEW_FILTERS.map((option) => (
          <DropdownItem
            key={option.value}
            radio
            active={option.value === filter.value}
            label={option.label}
            endElement={
              option.value === "unread" && unreadCount > 0 ? (
                <span className="text-[var(--text-tertiary)] tabular-nums">{unreadCount.toLocaleString()}</span>
              ) : null
            }
            onSelect={() => filter.onChange(option.value)}
          />
        ))}
      </DropdownSection>
      <DropdownDivider />
      <DropdownItem icon={Icon.Reload} label="Refresh" disabled={refresh.disabled} onSelect={refresh.onClick} />
      {onMarkAllRead ? (
        <DropdownItem icon={Icon.EnvelopeRead} label="Mark all as read" onSelect={onMarkAllRead} />
      ) : null}
      {emptyFolder ? (
        <DropdownItem icon={Icon.Trash} destructive label={emptyFolder.label} onSelect={emptyFolder.onClick} />
      ) : null}
    </Dropdown>
  );
}
