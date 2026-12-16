"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, History, MailOpen, Paperclip, Star, UserRound, type LucideIcon } from "lucide-react";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";
import {
  getMailSearchSuggestions,
  type MailSearchFilterCondition,
  type MailSearchSuggestion,
} from "@workspace/calendar-core";
import { useRecentContacts } from "@/hooks/use-recent-contacts";
import { SenderAvatar } from "./mail-avatar";

const SUGGESTION_ICONS: Record<MailSearchSuggestion["key"], LucideIcon> = {
  isUnread: MailOpen,
  hasAttachment: Paperclip,
  isFlagged: Star,
  after: CalendarDays,
  from: UserRound,
};
const PEOPLE_LIMIT = 4;
const ROW_CLASS =
  "cursor-pointer rounded-[10px] text-[var(--text-secondary)] transition-colors hover:bg-hover hover:text-foreground";

export interface MailSearchSuggestionsProps {
  accountEmail?: string | null;
  timezone?: string;
  recentSearches: string[];
  onAddCondition: (condition: MailSearchFilterCondition) => void;
  onSearchPerson: (email: string) => void;
  onUseRecent: (query: string) => void;
}

function firstName(displayName: string | undefined, email: string): string {
  return displayName?.trim().split(/\s+/)[0] || email.split("@")[0] || email;
}

function SuggestionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-[13.5px] font-medium text-muted-foreground max-md:text-sm">{title}</h2>
      {children}
    </section>
  );
}

/** What an empty, focused search field offers: filters, recent correspondents and this session's searches. */
export function MailSearchSuggestions({
  accountEmail,
  timezone,
  recentSearches,
  onAddCondition,
  onSearchPerson,
  onUseRecent,
}: MailSearchSuggestionsProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [openedAt] = useState(() => new Date());
  const { suggestions: people } = useRecentContacts({
    limit: PEOPLE_LIMIT,
    excludeEmails: accountEmail ? [accountEmail] : undefined,
  });
  const narrowing = getMailSearchSuggestions({ accountEmail, now: openedAt, timezone });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const enter = slideFadeIn(panel, { y: 6 }, { duration: 200, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, []);

  return (
    // Pressing a suggestion keeps the caret in the search field, so typing can carry on.
    <div
      ref={panelRef}
      role="region"
      aria-label="Search suggestions"
      onMouseDown={(event) => event.preventDefault()}
      className="absolute inset-0 z-10 flex flex-col gap-6 overflow-y-auto bg-background px-3.5 pt-4 pb-3 max-md:px-5"
    >
      <SuggestionSection title="Narrow to">
        <div className="flex flex-wrap gap-1.5">
          {narrowing.map((suggestion) => {
            const SuggestionIcon = SUGGESTION_ICONS[suggestion.key];
            return (
              <button
                key={suggestion.key}
                type="button"
                onClick={() => onAddCondition(suggestion.condition)}
                className={cn(ROW_CLASS, "inline-flex h-8 items-center gap-1.5 border border-border px-3 text-[13.5px] font-medium max-md:h-11")}
              >
                <SuggestionIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.25} />
                {suggestion.label}
              </button>
            );
          })}
        </div>
      </SuggestionSection>
      {people.length > 0 ? (
        <SuggestionSection title="People">
          <div className="flex gap-2">
            {people.map((person) => (
              <button
                key={person.email}
                type="button"
                onClick={() => onSearchPerson(person.email)}
                aria-label={`Mail from ${person.displayName || person.email}`}
                className={cn(ROW_CLASS, "flex w-[72px] min-w-0 flex-col items-center gap-1.5 py-1.5 text-[12.5px]")}
              >
                <SenderAvatar email={person.email} name={person.displayName} className="size-10" />
                <span className="max-w-full truncate px-1">{firstName(person.displayName, person.email)}</span>
              </button>
            ))}
          </div>
        </SuggestionSection>
      ) : null}
      {recentSearches.length > 0 ? (
        <SuggestionSection title="Recent">
          <div className="-mx-2 flex flex-col gap-1">
            {recentSearches.map((query) => (
              <button
                key={query}
                type="button"
                onClick={() => onUseRecent(query)}
                className={cn(ROW_CLASS, "flex h-10 items-center gap-3 px-2 text-left text-[14.5px] max-md:h-11")}
              >
                <History aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{query}</span>
              </button>
            ))}
          </div>
        </SuggestionSection>
      ) : null}
    </div>
  );
}
