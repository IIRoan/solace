import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  buildPaddedCalendarMonthRanges,
  getSurroundingCalendarDateRange,
  parseWorkingDays,
  createCalendarMap,
  createVisibleCalendarIdSet,
  transformCalendarEvents,
  resolveTimezone,
  wallClockToUtc,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useCommandPalette } from "@workspace/native-core/providers/CommandPaletteProvider";
import { useSheet } from "@/providers/SheetProvider";
import { isTimelineCalendarView } from "@/lib/calendar-views";
import { useCalendarView } from "@/providers/CalendarViewProvider";
import { eventsRangeQueryOptions } from "@/lib/calendar-query-options";
import { readCachedEventsForRange } from "@/lib/optimistic-events";
import {
  useCalendarScreenEvents,
  useCalendarScreenSettings,
  refetchAfterWrites,
  useRefreshAfterOutage,
} from "@/hooks/use-calendar-screen-queries";
import { useMoveCalendarEvent } from "@/hooks/use-move-calendar-event";
import { AppScreen } from "@workspace/native-core/components/layout";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import { CalendarScreenToolbar, ListsCard } from "@/components/lists/ListsPage";
import { ListsSheet } from "@/components/lists/ListsSheet";
import { useListsPage } from "@/hooks/use-lists-page";
import { CalendarDrawerSheet } from "@/components/calendar/CalendarDrawerSheet";
import { CalendarAccountSheet } from "@/components/CalendarAccountSheet";
import { CalendarsSheet } from "@/components/calendars/CalendarsSheet";
import { CalendarBottomChrome } from "@/components/calendar/CalendarBottomChrome";
import {
  CALENDAR_BAR_HEIGHT,
  calendarBottomChromeHeight,
} from "@/components/calendar/calendar-bottom-chrome-layout";
import {
  API_REACHABILITY_PROBES,
  ConnectionStatusCard,
} from "@workspace/native-core/components/ConnectionStatusCard";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveCalendarSwitcherDate } from "@/components/calendar/view-switcher-utils";
import { NativeTimelineCalendar } from "@/components/calendar/NativeTimelineCalendar";
import { NativeMonthCalendar } from "@/components/calendar/NativeMonthCalendar";
import { useCalendarViewNavigation } from "@/components/calendar/use-calendar-view-navigation";
import { NativeAgendaView } from "@/components/calendar/NativeAgendaView";
import { RecurringScopeModal } from "@/components/event/RecurringScopeModal";
import { createEventSheetStyles } from "@/components/event/event-sheet-styles";
import { useNativeRiftboundAutoSync } from "@/hooks/use-riftbound";
import { useCalendars, useFeedSyncWhileOpen } from "@/hooks/use-calendar-management";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToastBottomOffset } from "@workspace/native-core/providers/ToastProvider";

export default function CalendarScreen() {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const scopeStyles = useMemo(() => createEventSheetStyles(theme), [theme]);
  useToastBottomOffset(CALENDAR_BAR_HEIGHT + theme.spacing["2"]);
  const { openEventSheet } = useSheet();
  const { open: openSearch } = useCommandPalette();
  const queryClient = useQueryClient();
  const {
    activeView,
    currentDate,
    selectedDate,
    setCurrentDate,
    setSelectedDate,
  } = useCalendarView();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [calendarsOpen, setCalendarsOpen] = useState(false);
  const openDrawer = useCallback(() => setDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const openAccount = useCallback(() => setAccountOpen(true), []);
  const openCalendars = useCallback(() => setCalendarsOpen(true), []);
  const closeCalendars = useCallback(() => setCalendarsOpen(false), []);
  const closeAccount = useCallback(() => setAccountOpen(false), []);
  const lists = useListsPage();

  const settingsQuery = useCalendarScreenSettings();
  const {
    data: settings,
    isPending: settingsPending,
    isLoading: settingsFirstLoad,
  } = settingsQuery;
  const settingsLoading = settingsPending && !settings;
  useNativeRiftboundAutoSync(settings?.riftbound);
  useFeedSyncWhileOpen();
  useRefreshAfterOutage();
  const resolvedTimezone = resolveTimezone(settings?.timezone);
  const {
    timelineRef,
    monthRef,
    handleNavigateForward,
    handleNavigateBackward,
    handleTodayPress,
    handleMonthChange,
    handleMonthDayPress,
    handleMonthCreateAtDay,
  } = useCalendarViewNavigation(resolvedTimezone);
  const timeFormat = useUserTimeFormat();
  const workingDays = useMemo(
    () => parseWorkingDays(settings?.workingDays),
    [settings?.workingDays],
  );

  const compact = settings?.compactView ?? false;

  const calendarsQuery = useCalendars();
  const calendars = calendarsQuery.data;

  const detailDateRange = useMemo(
    () =>
      getSurroundingCalendarDateRange({
        // The range helper takes an instant; noon keeps the selected picker day in the account zone.
        currentDate: wallClockToUtc(selectedDate, 12, 0, resolvedTimezone),
        view: activeView,
        weekStartDay: settings?.weekStartDay ?? 1,
        pageRadius: 2,
        timezone: resolvedTimezone,
      }),
    [selectedDate, activeView, settings?.weekStartDay, resolvedTimezone],
  );

  // Every page change is a new range key; seeding it from prefetched months keeps it real cache data that optimistic writes reach.
  const detailSeed = useMemo(
    () =>
      readCachedEventsForRange(
        queryClient,
        detailDateRange.start,
        detailDateRange.end,
      ),
    [queryClient, detailDateRange],
  );

  const eventsQuery = useCalendarScreenEvents({
    start: detailDateRange.start,
    end: detailDateRange.end,
    enabled: !settingsLoading,
    seed: detailSeed,
  });
  const detailEventsData = eventsQuery.data;
  // Without its calendars no event is visible, so until they load the views are loading too.
  const viewLoading =
    eventsQuery.isLoading || eventsQuery.isPlaceholderData || calendarsQuery.isLoading;
  const screenQueries = [settingsQuery, calendarsQuery, eventsQuery];
  const refresh = () => refetchAfterWrites(screenQueries);

  useEffect(() => {
    for (const range of buildPaddedCalendarMonthRanges(currentDate, {
      adjacentMonthDepth: 2,
      timezone: resolvedTimezone,
    })) {
      void queryClient.prefetchQuery({
        ...eventsRangeQueryOptions(range.start, range.end),
        staleTime: 120_000,
      });
    }
  }, [currentDate, queryClient, resolvedTimezone]);

  const { moveEvent, asking, answerScope } = useMoveCalendarEvent(resolvedTimezone);

  const calendarList = useMemo(() => calendars ?? [], [calendars]);
  const calendarMap = useMemo(
    () => createCalendarMap(calendarList),
    [calendarList],
  );
  const visibleCalendarIds = useMemo(
    () =>
      createVisibleCalendarIdSet(calendarList, (id) => {
        const cal = calendarMap.get(id);
        return cal?.isVisible ?? true;
      }),
    [calendarList, calendarMap],
  );

  const decoratedDetailEvents = useMemo(
    () =>
      transformCalendarEvents(
        detailEventsData?.events ?? [],
        calendarMap,
        visibleCalendarIds,
      ),
    [detailEventsData?.events, calendarMap, visibleCalendarIds],
  );

  const handleTimelineEventPress = useCallback(
    (eventId: string) => {
      openEventSheet({ type: "view", eventId });
    },
    [openEventSheet],
  );

  const handleTimeSlotPress = useCallback(
    (slot: { date: string; hour: string }) => {
      openEventSheet({
        type: "create",
        date: slot.date,
        hour: slot.hour,
      });
    },
    [openEventSheet],
  );

  const handleTimeRangeCreate = useCallback(
    (range: { start: string; end: string }) => {
      openEventSheet({ type: "create", start: range.start, end: range.end });
    },
    [openEventSheet],
  );

  const handleNewEvent = useCallback(() => {
    openEventSheet({ type: "create" });
  }, [openEventSheet]);

  const handleTimelineDateChange = useCallback(
    (date: Date, committed: boolean) => {
      setCurrentDate(date);
      if (committed) {
        setSelectedDate(date);
      }
    },
    [setCurrentDate, setSelectedDate],
  );

  const switcherDate = resolveCalendarSwitcherDate({
    view: activeView,
    currentDate,
    selectedDate,
  });

  return (
    <>
      <AppScreen
        header={
          <CalendarScreenToolbar
            lists={lists}
            currentDate={switcherDate}
            timezone={resolvedTimezone}
            onTodayPress={lists.enabled ? handleTodayPress : undefined}
            onOpenDrawer={openDrawer}
            onOpenCalendars={openCalendars}
            onOpenAccount={openAccount}
          />
        }
        footer={
          <CalendarBottomChrome
            onTodayPress={handleTodayPress}
            onSearchPress={openSearch}
            onNewEvent={handleNewEvent}
            lists={lists}
          />
        }
      >
        <ListsCard lists={lists} style={styles.sheet}>
          <CalendarLoadGate queries={screenQueries} events={eventsQuery} waiting={settingsFirstLoad} theme={theme}>
            {isTimelineCalendarView(activeView) ? (
              <NativeTimelineCalendar
                ref={timelineRef}
                view={activeView}
                selectedDate={selectedDate}
                events={decoratedDetailEvents}
                timezone={resolvedTimezone}
                weekStartDay={settings?.weekStartDay ?? 1}
                workingDays={workingDays}
                timeFormat={timeFormat}
                defaultEventDuration={settings?.defaultEventDuration ?? 60}
                compact={compact}
                swipeEnabled
                isLoading={viewLoading}
                onEventPress={handleTimelineEventPress}
                onTimeSlotPress={handleTimeSlotPress}
                onTimeRangeCreate={handleTimeRangeCreate}
                onDateChange={handleTimelineDateChange}
                onEventMove={moveEvent}
              />
            ) : activeView === "month" ? (
              <NativeMonthCalendar
                ref={monthRef}
                selectedDate={selectedDate}
                events={decoratedDetailEvents}
                timezone={resolvedTimezone}
                weekStartDay={settings?.weekStartDay ?? 1}
                workingDays={workingDays}
                timeFormat={timeFormat}
                showWeekNumbers={settings?.showWeekNumbers ?? false}
                compact={compact}
                isLoading={viewLoading}
                onDayPress={handleMonthDayPress}
                onCreateAtDay={handleMonthCreateAtDay}
                onEventPress={handleTimelineEventPress}
                onMonthChange={handleMonthChange}
              />
            ) : (
              <NativeAgendaView
                selectedDate={selectedDate}
                events={decoratedDetailEvents}
                timezone={resolvedTimezone}
                timeFormat={timeFormat}
                compact={compact}
                isLoading={viewLoading}
                onRefresh={refresh}
                onEventPress={handleTimelineEventPress}
              />
            )}
          </CalendarLoadGate>
        </ListsCard>
      </AppScreen>
      <ConnectionStatusCard
        probes={API_REACHABILITY_PROBES}
        bottom={calendarBottomChromeHeight(theme, insets.bottom) + 8}
      />
      <CalendarDrawerSheet
        visible={drawerOpen}
        onDismiss={closeDrawer}
        onTodayPress={handleTodayPress}
        onForwardPress={handleNavigateForward}
        onBackwardPress={handleNavigateBackward}
      />
      <CalendarsSheet visible={calendarsOpen} onDismiss={closeCalendars} />
      <CalendarAccountSheet visible={accountOpen} onDismiss={closeAccount} />
      <ListsSheet lists={lists} />
      <RecurringScopeModal
        action="reschedule"
        visible={asking}
        styles={scopeStyles}
        onSelect={answerScope}
        onClose={() => answerScope(null)}
      />
    </>
  );
}

interface LoadedQuery {
  isLoadingError: boolean;
  refetch: () => Promise<unknown>;
}

/** Views wait for the account time zone so they never paint a day in the wrong zone first, and give way to an error that can be retried. */
function CalendarLoadGate({
  queries,
  events,
  waiting,
  theme,
  children,
}: {
  queries: readonly LoadedQuery[];
  events: LoadedQuery;
  waiting: boolean;
  theme: ThemeTokens;
  children: ReactNode;
}) {
  const failed = queries.filter((query) => query.isLoadingError);
  if (failed.length > 0) {
    return (
      <LoadError
        title={failed.every((query) => query === events) ? "Couldn't load these dates" : "Couldn't load your calendar"}
        onRetry={() => {
          // repo-rules-allow async-promise-handling: a refetch reports its failure on the query and never rejects.
          for (const query of failed) void query.refetch();
        }}
      />
    );
  }
  if (waiting) {
    return <CenteredLoader theme={theme} size="small" color={theme.colors.mutedForeground} />;
  }
  return children;
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    sheet: {
      flex: 1,
      minHeight: 0,
      paddingTop: theme.spacing["2"],
      overflow: "hidden",
      borderTopLeftRadius: theme.borderRadius.sheet,
      borderTopRightRadius: theme.borderRadius.sheet,
      backgroundColor: theme.colors.card,
    } satisfies ViewStyle,
  });
}
