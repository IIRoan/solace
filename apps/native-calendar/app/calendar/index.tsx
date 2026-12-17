import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  buildPaddedCalendarMonthRanges,
  parseWorkingDays,
  createCalendarMap,
  createVisibleCalendarIdSet,
  transformCalendarEvents,
  resolveTimezone,
  wallClockToUtc,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useCommandPalette } from "@workspace/native-core/providers/CommandPaletteProvider";
import { useSheet } from "../../src/providers/SheetProvider";
import { isTimelineCalendarView } from "../../src/lib/calendar-views";
import { useCalendarView } from "../../src/providers/CalendarViewProvider";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { readCachedEventsForRange } from "../../src/lib/optimistic-events";
import {
  useCalendarScreenCalendars,
  useCalendarScreenEvents,
  useCalendarScreenSettings,
  useMoveCalendarEvent,
} from "../../src/hooks/use-calendar-screen-queries";
import { getSurroundingCalendarDateRange } from "../../src/components/calendar/navigation-utils";
import { AppScreen } from "@workspace/native-core/components/layout";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import { CalendarScreenToolbar, ListsCard } from "../../src/components/lists/ListsPage";
import { ListsSheet } from "../../src/components/lists/ListsSheet";
import { useListsPage } from "../../src/hooks/use-lists-page";
import { CalendarDrawerSheet } from "../../src/components/calendar/CalendarDrawerSheet";
import { CalendarAccountSheet } from "../../src/components/CalendarAccountSheet";
import { CalendarsSheet } from "../../src/components/calendars/CalendarsSheet";
import { CalendarBottomChrome } from "../../src/components/calendar/CalendarBottomChrome";
import { calendarBottomChromeHeight } from "../../src/components/calendar/calendar-bottom-chrome-layout";
import {
  API_REACHABILITY_PROBES,
  ConnectionStatusCard,
} from "@workspace/native-core/components/ConnectionStatusCard";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveCalendarSwitcherDate } from "../../src/components/calendar/view-switcher-utils";
import { NativeTimelineCalendar } from "../../src/components/calendar/NativeTimelineCalendar";
import { NativeMonthCalendar } from "../../src/components/calendar/NativeMonthCalendar";
import { useCalendarViewNavigation } from "../../src/components/calendar/use-calendar-view-navigation";
import { NativeAgendaView } from "../../src/components/calendar/NativeAgendaView";
import type { KitEventMove } from "../../src/components/calendar/calendar-kit-adapter";
import { useNativeRiftboundAutoSync } from "../../src/hooks/use-riftbound";
import { useFeedSyncWhileOpen } from "../../src/hooks/use-calendar-management";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

export default function CalendarScreen() {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { openEventSheet } = useSheet();
  const { open: openSearch } = useCommandPalette();
  const queryClient = useQueryClient();
  const {
    activeView,
    currentDate,
    selectedDate,
    setActiveView,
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

  const {
    data: settings,
    isPending: settingsPending,
    isLoading: settingsFirstLoad,
  } = useCalendarScreenSettings();
  const settingsLoading = settingsPending && !settings;
  useNativeRiftboundAutoSync(settings?.riftbound);
  useFeedSyncWhileOpen();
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

  const { data: calendars } = useCalendarScreenCalendars();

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

  const { data: detailEventsData, isLoading: detailEventsLoading } =
    useCalendarScreenEvents({
      start: detailDateRange.start,
      end: detailDateRange.end,
      enabled: !settingsLoading,
      seed: detailSeed,
    });

  useEffect(() => {
    for (const range of buildPaddedCalendarMonthRanges(currentDate, {
      adjacentMonthDepth: 2,
      timezone: resolvedTimezone,
    })) {
      void queryClient.prefetchQuery({
        queryKey: QUERY_KEYS.events(
          range.start.toISOString(),
          range.end.toISOString(),
        ),
        queryFn: () => calendarApiService.getEvents(range.start, range.end),
        staleTime: 120_000,
      });
    }
  }, [currentDate, queryClient, resolvedTimezone]);

  useEffect(() => {
    if (settings?.defaultView) {
      setActiveView(settings.defaultView);
    }
  }, [settings?.defaultView, setActiveView]);

  const moveEventMutation = useMoveCalendarEvent(resolvedTimezone);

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

  const handleTimelineEventMove = useCallback(
    async (move: KitEventMove) => {
      await moveEventMutation.mutateAsync(move);
    },
    [moveEventMutation],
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
          {settingsFirstLoad ? (
            // Views wait for the account time zone so they never paint a day in the wrong zone first.
            <CenteredLoader
              theme={theme}
              size="small"
              color={theme.colors.mutedForeground}
            />
          ) : isTimelineCalendarView(activeView) ? (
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
              swipeEnabled
              isLoading={detailEventsLoading}
              onEventPress={handleTimelineEventPress}
              onTimeSlotPress={handleTimeSlotPress}
              onTimeRangeCreate={handleTimeRangeCreate}
              onDateChange={handleTimelineDateChange}
              onEventMove={handleTimelineEventMove}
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
              isLoading={detailEventsLoading}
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
              isLoading={detailEventsLoading}
              onEventPress={handleTimelineEventPress}
            />
          )}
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
    </>
  );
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
