"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import {
  AtSign,
  CalendarDays,
  Folder,
  HardDrive,
  ListFilter,
  Mail,
  MailOpen,
  Paperclip,
  Star,
  Tag,
  TextSearch,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import {
  MAIL_FILTER_SECTION_TITLES,
  describeMailSearchFilters,
  getMailFilterOptions,
  removeMailActiveFilter,
  type MailActiveFilter,
  type MailFilterIcon,
  type MailFilterOption,
  type MailSearchContext,
  type MailSearchFilters,
} from "@workspace/calendar-core";
import { useRecentContacts } from "@/hooks/use-recent-contacts";
import { SenderAvatar } from "./mail-avatar";

const FILTER_ICONS: Record<MailFilterIcon, LucideIcon> = {
  person: UserRound,
  recipient: AtSign,
  words: TextSearch,
  attachment: Paperclip,
  unread: Mail,
  read: MailOpen,
  starred: Star,
  date: CalendarDays,
  folder: Folder,
  label: Tag,
  size: HardDrive,
};
const PEOPLE_LIMIT = 2;
const ROW_CLASS = "flex h-9 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-[14px] max-md:h-11";
const HEADING_CLASS = "px-2.5 pt-2.5 pb-1 text-xs font-medium text-muted-foreground";

export interface MailFilterPickerProps {
  filters: MailSearchFilters;
  onFiltersChange: (filters: MailSearchFilters) => void;
  context: MailSearchContext;
  currentMailboxId: string | null;
  accountEmail?: string | null;
  timezone?: string;
}

function FilterIcon({ icon }: { icon: MailFilterIcon }) {
  const Glyph = FILTER_ICONS[icon];
  return <Glyph aria-hidden className="size-4 shrink-0 text-[var(--icon-secondary)]" />;
}

function OptionLabel({ option }: { option: MailFilterOption }) {
  const { label, match } = option;
  if (!match) return <span className="truncate">{label}</span>;
  return (
    <span className="truncate">
      {label.slice(0, match.start)}
      <span className="font-semibold text-accent">{label.slice(match.start, match.end)}</span>
      {label.slice(match.end)}
    </span>
  );
}

function groupBySection(options: MailFilterOption[]) {
  const groups: { section: MailFilterOption["section"]; entries: { option: MailFilterOption; index: number }[] }[] = [];
  options.forEach((option, index) => {
    const last = groups[groups.length - 1];
    if (last?.section === option.section) last.entries.push({ option, index });
    else groups.push({ section: option.section, entries: [{ option, index }] });
  });
  return groups;
}

/** Filters that are on, then what can be added; typing finds the filter meant, and arrows with Enter add it without the mouse. */
export function MailFilterPicker({
  filters,
  onFiltersChange,
  context,
  currentMailboxId,
  accountEmail,
  timezone,
}: MailFilterPickerProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [openedAt] = useState(() => new Date());
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const { suggestions: people, contacts } = useRecentContacts({
    query,
    limit: PEOPLE_LIMIT,
    excludeEmails: accountEmail ? [accountEmail] : undefined,
  });
  const names = new Map(contacts.map((contact) => [contact.email.toLowerCase(), contact.displayName?.trim()]));
  const active = describeMailSearchFilters(filters, {
    now: openedAt,
    timezone,
    accountEmail,
    nameFor: (email) => names.get(email.toLowerCase()) || undefined,
  });
  const options = getMailFilterOptions({
    query,
    filters,
    context,
    people: query.trim() ? people : [],
    accountEmail,
    currentMailboxId,
    now: openedAt,
    timezone,
  });
  const highlighted = Math.min(activeIndex, options.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  const add = (option: MailFilterOption) => {
    onFiltersChange({ ...filters, conditions: [...filters.conditions, option.condition] });
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const remove = (filter: MailActiveFilter) => {
    onFiltersChange(removeMailActiveFilter(filters, filter));
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (options.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((highlighted + step + options.length) % options.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = options[highlighted];
      if (option) add(option);
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-1">
      <div className="flex h-10 shrink-0 items-center gap-2.5 rounded-[10px] bg-muted px-3 max-md:h-11">
        <ListFilter aria-hidden className="size-4 shrink-0 text-[var(--icon-tertiary)]" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Filter by"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length > 0 ? optionId(highlighted) : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Filter by person, folder, date…"
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 border-0 bg-transparent text-[14.5px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:outline-none max-md:text-base"
        />
      </div>
      <div className="flex min-h-0 flex-col overflow-y-auto">
        {active.length > 0 ? (
          <section aria-label="Filters on">
            <h3 className={HEADING_CLASS}>On</h3>
            <ul className="flex flex-col gap-1">
              {active.map((filter) => (
                <li key={filter.key} className={cn(ROW_CLASS, "pr-1 text-foreground")}>
                  <FilterIcon icon={filter.icon} />
                  <span className="min-w-0 flex-1 truncate">{filter.label}</span>
                  <button
                    type="button"
                    onClick={() => remove(filter)}
                    aria-label={`Remove ${filter.label}`}
                    className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--icon-secondary)] transition-colors hover:bg-hover hover:text-foreground max-md:size-11"
                  >
                    <X aria-hidden className="size-3.5" strokeWidth={2.25} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <div id={listId} role="listbox" aria-label="Filters to add">
          {groupBySection(options).map((group) => (
            <div key={group.section} role="group" aria-label={MAIL_FILTER_SECTION_TITLES[group.section]}>
              <div aria-hidden className={HEADING_CLASS}>
                {MAIL_FILTER_SECTION_TITLES[group.section]}
              </div>
              <div className="flex flex-col gap-1">
                {group.entries.map(({ option, index }) => (
                  // The field keeps focus and drives these rows through aria-activedescendant, so they stay out of the tab order.
                  <button
                    key={option.id}
                    type="button"
                    id={optionId(index)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === highlighted}
                    onMouseMove={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => add(option)}
                    className={cn(
                      ROW_CLASS,
                      "w-full cursor-pointer text-left text-foreground",
                      index === highlighted && "bg-hover",
                    )}
                  >
                    {option.email ? (
                      <SenderAvatar email={option.email} className="size-[22px]" />
                    ) : (
                      <FilterIcon icon={option.icon} />
                    )}
                    <OptionLabel option={option} />
                    {index === highlighted ? (
                      <kbd aria-hidden className="ml-auto rounded-md bg-background px-1.5 text-xs text-muted-foreground max-md:hidden">
                        ↵
                      </kbd>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
