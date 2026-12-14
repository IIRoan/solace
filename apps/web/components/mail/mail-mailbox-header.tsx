"use client";

import { useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactElement, type ReactNode, type Ref } from "react";
import { ChevronDown, ListFilter, RefreshCw, RotateCcw, Search, X } from "lucide-react";
import { SimpleTooltip, Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/ui/tooltip";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";
import { Dropdown, DropdownDivider, DropdownItem, DropdownSection, Icon } from "@workspace/ui/solace";
import { AdvancedSearchPanel, AdvancedSearchToggle } from "./advanced-search-panel";
import { filtersToChips } from "@/lib/mail/mail-search-filter";
import type { MailSearchFilters } from "@/lib/mail/mail-search-filter";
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
    open: boolean;
    value: string;
    busy: boolean;
    onOpenChange: (open: boolean) => void;
    onChange: (value: string) => void;
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
    onClear: () => void;
  };
  advanced: {
    filters: MailSearchFilters;
    expanded: boolean;
    onFiltersChange: (filters: MailSearchFilters) => void;
    onExpandedChange: (expanded: boolean) => void;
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
  advanced,
  refresh,
  emptyFolder,
  onMarkAllRead,
}: MailMailboxHeaderProps) {
  return (
    <div className="@container flex shrink-0 flex-col">
      <div className="flex h-11 items-center pr-1 pl-3.5 max-md:h-12">
        {search.open ? (
          <MailboxSearchField title={title} search={search} searchInputRef={searchInputRef} advanced={advanced} />
        ) : (
          <>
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
            <SimpleTooltip content="Search">
              <button
                type="button"
                data-test="mailbox-search"
                aria-label="Search"
                onClick={() => search.onOpenChange(true)}
                className={ICON_BUTTON_CLASS}
              >
                <Search aria-hidden className="size-[18px]" />
              </button>
            </SimpleTooltip>
          </>
        )}
        <MailboxFilterMenu
          filter={filter}
          unreadCount={unreadCount}
          refresh={refresh}
          emptyFolder={emptyFolder}
          onMarkAllRead={onMarkAllRead}
        />
      </div>
      {search.open ? (
        <AdvancedSearchPanel
          className="px-3.5 pt-1 pb-2.5"
          filters={advanced.filters}
          onFiltersChange={advanced.onFiltersChange}
          expanded={advanced.expanded}
          onExpandedChange={advanced.onExpandedChange}
        />
      ) : null}
    </div>
  );
}

function MailboxTitle({
  title,
  unreadCount,
  renderMailboxMenu,
}: Pick<MailMailboxHeaderProps, "title" | "unreadCount" | "renderMailboxMenu">) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The folder or label name crossfades when it changes or comes back from search; the buttons beside it stay put.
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

/** Search takes the title's place: one field holding the query, its progress, the filters and its close button. */
function MailboxSearchField({
  title,
  search,
  searchInputRef,
  advanced,
}: Pick<MailMailboxHeaderProps, "title" | "search" | "searchInputRef" | "advanced">) {
  const fieldRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const enter = slideFadeIn(field, null, { duration: 160, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, []);
  return (
    <div
      ref={fieldRef}
      data-field
      className="mr-1 flex h-[38px] min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-muted pr-1 pl-3 max-md:h-11"
    >
      <Search aria-hidden size={16} strokeWidth={2} className="shrink-0 text-[var(--icon-tertiary)]" />
      <input
        ref={searchInputRef}
        type="search"
        value={search.value}
        onChange={(event) => search.onChange(event.target.value)}
        onKeyDown={search.onKeyDown}
        aria-label="Search messages"
        placeholder={`Search ${title}`}
        className="h-full min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground shadow-none placeholder:text-muted-foreground max-md:text-base [&::-webkit-search-cancel-button]:appearance-none"
      />
      {search.busy ? (
        <RotateCcw aria-hidden size={13} strokeWidth={2} className="shrink-0 animate-spin text-[var(--icon-tertiary)]" />
      ) : null}
      <AdvancedSearchToggle
        expanded={advanced.expanded}
        onExpandedChange={advanced.onExpandedChange}
        activeCount={filtersToChips(advanced.filters).length}
      />
      <button
        type="button"
        onClick={() => {
          search.onClear();
          search.onOpenChange(false);
        }}
        className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--icon-secondary)] transition-colors hover:bg-[var(--bg-overlay-tertiary)] hover:text-foreground max-md:size-11"
        aria-label="Close search"
      >
        <X aria-hidden size={16} strokeWidth={2} />
      </button>
    </div>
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
