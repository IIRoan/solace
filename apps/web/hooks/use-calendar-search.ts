"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import {
  getEventCalendarDate,
  groupEventSearchResultsByDay,
  resolveTimezone,
  type EventSearchDayItem,
  type UnifiedSearchResult,
} from "@workspace/calendar-core";
import { useCalendarContext } from "@workspace/ui/components/calendar";
import { useCommandPalette } from "@/components/command-palette-context";
import { buildMailUrlFromIds } from "@/lib/mail/mail-url";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { useNow } from "./use-now";
import { useSettings } from "./use-settings";
import { useUnifiedSearch } from "./use-unified-search";

type Result = UnifiedSearchResult<JmapEmailMessage>;
type EventResult = Extract<Result, { source: "calendar" }>;
type MailResult = Extract<Result, { source: "mail" }>;
export type CalendarSearchEventRow = EventSearchDayItem<EventResult> & { index: number };
export type CalendarSearchMailRow = { result: MailResult; index: number };

const EVENT_RESULT_LIMIT = 15;
/** Calendar search leads with events; mail that matches follows in a few rows. */
const MAIL_RESULT_LIMIT = 3;
const MIN_QUERY_LENGTH = 2;

/** The search card under Calendar's toolbar: events by day, then a few mails, all searched on the device. */
export function useCalendarSearch({ onClose }: { onClose: () => void }) {
  const { settings } = useSettings();
  const timezone = resolveTimezone(settings?.timezone);
  const now = useNow();
  const { setCurrentDate } = useCalendarContext();
  const { openEventEditor } = useCommandPalette();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selection, setSelection] = useState({ query: "", index: 0 });

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 200);
    return () => clearTimeout(timer);
  }, [query]);

  const searching = debouncedQuery.trim().length >= MIN_QUERY_LENGTH;
  const { results, isFetching, retryEvents } = useUnifiedSearch({
    query: debouncedQuery,
    enabled: searching,
    includeMail: true,
    includeCalendar: true,
    limit: EVENT_RESULT_LIMIT,
    limitEachSource: true,
    timezone,
  });

  const groupedDays = groupEventSearchResultsByDay(
    results.filter((result): result is EventResult => result.source === "calendar"),
    now,
    timezone,
  );
  // Rows are numbered in list order, so the keyboard walks them as they read: events by day, then mail.
  const days = groupedDays.map((day, position) => {
    const first = groupedDays
      .slice(0, position)
      .reduce((total, earlier) => total + earlier.items.length, 0);
    return { ...day, rows: day.items.map((item, offset) => ({ ...item, index: first + offset })) };
  });
  const eventCount = groupedDays.reduce((total, day) => total + day.items.length, 0);
  const mail = results
    .filter((result): result is MailResult => result.source === "mail")
    .slice(0, MAIL_RESULT_LIMIT)
    .map((result, offset) => ({ result, index: eventCount + offset }));
  const rowCount = searching ? eventCount + mail.length : 0;
  // A new query starts at its first row.
  const selectedIndex =
    selection.query === debouncedQuery ? Math.min(selection.index, Math.max(rowCount - 1, 0)) : 0;

  const openEvent = (row: CalendarSearchEventRow, inPanel: boolean) => {
    setCurrentDate(getEventCalendarDate({ ...row.result.event, start: row.start, end: row.end }, timezone));
    onClose();
    if (inPanel) openEventEditor(row.result.event, { eventViewMode: "view" });
  };

  const openMail = (row: CalendarSearchMailRow) => {
    onClose();
    window.location.href = buildMailUrlFromIds(
      row.result.mailboxIds?.[0],
      row.result.messageId,
      row.result.message.messageId,
    );
  };

  const openRow = (index: number, inPanel: boolean) => {
    const eventRow = days.flatMap((day) => day.rows).find((row) => row.index === index);
    if (eventRow) {
      openEvent(eventRow, inPanel);
      return;
    }
    const mailRow = mail.find((row) => row.index === index);
    if (mailRow) openMail(mailRow);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rowCount > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelection({ query: debouncedQuery, index: (selectedIndex + step + rowCount) % rowCount });
      return;
    }
    if (event.key === "Enter" && rowCount > 0) {
      event.preventDefault();
      // Cmd or Ctrl with Enter only shows the event's day.
      openRow(selectedIndex, !(event.metaKey || event.ctrlKey));
    }
  };

  return {
    query,
    setQuery,
    debouncedQuery,
    searching,
    loading: searching && isFetching,
    days: searching ? days : [],
    mail: searching ? mail : [],
    rowCount,
    /** Set when nothing is shown because the events themselves failed to load. */
    retry: searching && rowCount === 0 ? retryEvents : undefined,
    selectedIndex,
    timezone,
    onKeyDown,
    openEvent,
    openMail,
  };
}
