import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import {
  CalendarBody,
  CalendarContainer,
  CalendarHeader,
  type CalendarKitHandle,
  type DateOrDateTime,
  type DraggableEventProps,
  type DraggingEventProps,
  type PackedAllDayEvent,
  type PackedEvent,
  type RenderHourProps,
  type WeekdayNumbers,
} from "@howljs/calendar-kit";
import type {
  DecoratedCalendarEvent,
  TimeFormat,
} from "@workspace/calendar-core";
import { resolveTimezone } from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  KIT_COMPACT_HOUR_HEIGHT,
  KIT_DRAG_STEP_MINUTES,
  KIT_HOUR_HEIGHT,
  KIT_NUMBER_OF_DAYS,
  kitBackgroundToCreateSlot,
  kitScrollByDay,
  parseKitVisibleDate,
  shouldSyncTimelineDate,
  timelineScrollHour,
  fromKitPageDate,
  toKitDayShadeRegions,
  toKitFirstDay,
  toKitHourFormat,
  toKitHourWidth,
  toKitInitialDate,
  toKitPageDate,
  type KitCreateSlot,
  type KitEventMove,
  type TimelineKitView,
} from "./calendar-kit-adapter";
import { TIMELINE_EVENT_INSET, toKitTheme } from "./calendar-kit-theme";
import { TimelineDraggingEvent } from "./TimelineDraggingEvent";
import { TimelineEventBlock } from "./TimelineEventBlock";
import { TimelineSelectedEvent } from "./TimelineSelectedEvent";
import { timelineMinEventMinutes } from "./timeline-event-content";
import { timelineEventTime } from "./timeline-event-time";
import { TimelineHourHeightContext } from "./timeline-hour-height";
import { GRID_TEXT_MAX_SCALE, useCalendarTextScale } from "./use-calendar-text-scale";
import { useKitEvents } from "./use-kit-events";
import { useTimelineDrag } from "./use-timeline-drag";

function renderTimelineHour(props: RenderHourProps) {
  return (
    <Text
      style={props.style}
      numberOfLines={1}
      ellipsizeMode="clip"
      maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
    >
      {props.hourStr}
    </Text>
  );
}

/** Half-hour lines are left out to keep the grid quiet. */
function renderTimelineHourLine({
  index,
  borderColor,
}: {
  index: number;
  borderColor: string;
}) {
  return Number.isInteger(index) ? (
    <View style={[styles.hourLine, { backgroundColor: borderColor }]} />
  ) : null;
}

export type NativeTimelineCalendarHandle = {
  goToDate: (date: Date, options?: { animated?: boolean; hourScroll?: boolean }) => void;
  goToNextPage: (animated?: boolean) => void;
  goToPrevPage: (animated?: boolean) => void;
};

interface NativeTimelineCalendarProps {
  view: TimelineKitView;
  selectedDate: Date;
  events: DecoratedCalendarEvent[];
  timezone: string;
  weekStartDay: number;
  workingDays: readonly number[];
  timeFormat: TimeFormat;
  defaultEventDuration: number;
  /** Shorter hours, so more of the day is on screen. */
  compact: boolean;
  swipeEnabled?: boolean;
  isLoading?: boolean;
  onEventPress: (eventId: string) => void;
  onTimeSlotPress: (slot: KitCreateSlot) => void;
  /** A range swept with a long press and drag, as UTC instants. */
  onTimeRangeCreate: (range: { start: string; end: string }) => void;
  onDateChange: (date: Date, committed: boolean) => void;
  onEventMove: (move: KitEventMove) => void | Promise<void>;
}

export const NativeTimelineCalendar = forwardRef<
  NativeTimelineCalendarHandle,
  NativeTimelineCalendarProps
>(function NativeTimelineCalendar(
  {
    view,
    selectedDate,
    events,
    timezone,
    weekStartDay,
    workingDays,
    timeFormat,
    defaultEventDuration,
    compact,
    swipeEnabled = true,
    isLoading = false,
    onEventPress,
    onTimeSlotPress,
    onTimeRangeCreate,
    onDateChange,
    onEventMove,
  },
  ref,
) {
  const { theme } = useTheme();
  const calendarRef = useRef<CalendarKitHandle>(null);
  const resolvedTimezone = resolveTimezone(timezone);
  const textScale = useCalendarTextScale();
  const hourHeight = compact ? KIT_COMPACT_HOUR_HEIGHT : KIT_HOUR_HEIGHT;
  const allDayRowMinutes = ((theme.spacing["8"] * textScale) / hourHeight) * 60;
  const kitTheme = useMemo(() => toKitTheme(theme, view, textScale), [textScale, theme, view]);
  const dayShadeRegions = useMemo(
    () =>
      toKitDayShadeRegions(workingDays, {
        workday: theme.colors.calendarWorkday,
        weekend: theme.colors.calendarWeekend,
      }),
    [workingDays, theme.colors.calendarWorkday, theme.colors.calendarWeekend],
  );
  const initialDate = toKitInitialDate(toKitPageDate(view, selectedDate));
  const lastDateKeyRef = useRef(initialDate);

  const kitEvents = useKitEvents(events, resolvedTimezone);

  const eventsById = useMemo(
    () => new Map(events.map((event) => [event.id, event])),
    [events],
  );

  const {
    isDraggingRef,
    selectedId,
    clearSelection,
    handleDragEventStart,
    handleDragEventEnd,
    handleResizeStart,
    handleResizeEnd,
    handleEventAction,
    handleDragCreateStart,
    handleDragCreateEnd,
  } = useTimelineDrag({
    view,
    timezone: resolvedTimezone,
    eventsById,
    lastDateKeyRef,
    onDateChange,
    onEventMove,
    onTimeRangeCreate,
  });

  const selectedEvent = useMemo(
    () => kitEvents.find((event) => event.id === selectedId && "dateTime" in event.start),
    [kitEvents, selectedId],
  );

  const scrollHour = useCallback(
    (date: Date) =>
      timelineScrollHour({
        view,
        selectedDate: date,
        now: new Date(),
        timezone: resolvedTimezone,
        weekStartDay,
      }),
    [resolvedTimezone, view, weekStartDay],
  );

  const emitDate = useCallback(
    (value: string, committed: boolean) => {
      if (!shouldSyncTimelineDate(isDraggingRef.current)) {
        return;
      }

      const kitDate = parseKitVisibleDate(value, resolvedTimezone);
      const key = toKitInitialDate(kitDate);
      if (committed) {
        clearSelection();
        lastDateKeyRef.current = key;
      }
      onDateChange(fromKitPageDate(view, kitDate), committed);
    },
    [clearSelection, isDraggingRef, onDateChange, resolvedTimezone, view],
  );

  const handleChange = useCallback((value: string) => emitDate(value, false), [emitDate]);
  const handleDateChanged = useCallback((value: string) => emitDate(value, true), [emitDate]);

  const handlePressEvent = useCallback(
    (event: { id: string }) => {
      clearSelection();
      onEventPress(event.id);
    },
    [clearSelection, onEventPress],
  );

  const handlePressBackground = useCallback(
    (slot: DateOrDateTime) => {
      clearSelection();
      // The first tap beside a selected event only lets go of it.
      if (selectedEvent) return;
      onTimeSlotPress(kitBackgroundToCreateSlot(slot, resolvedTimezone));
    },
    [clearSelection, onTimeSlotPress, resolvedTimezone, selectedEvent],
  );

  const handlePressDayNumber = useCallback(
    (date: string) => {
      if (!shouldSyncTimelineDate(isDraggingRef.current)) {
        return;
      }

      const center = parseKitVisibleDate(date, resolvedTimezone);
      onDateChange(center, true);
    },
    [isDraggingRef, onDateChange, resolvedTimezone],
  );

  const renderDraggingEvent = useCallback(
    (props: DraggingEventProps) => (
      <TimelineDraggingEvent {...props} narrow={view === "week"} />
    ),
    [view],
  );

  const renderSelectedEvent = useCallback(
    (props: DraggableEventProps) => (
      <TimelineSelectedEvent
        {...props}
        narrow={view === "week"}
        time={timelineEventTime(eventsById.get(selectedId ?? ""), resolvedTimezone, timeFormat, theme)}
        onResizeStart={handleResizeStart}
      />
    ),
    [eventsById, handleResizeStart, resolvedTimezone, selectedId, theme, timeFormat, view],
  );

  const renderEventBlock = useCallback(
    (event: PackedEvent | PackedAllDayEvent, allDay: boolean) => (
      <TimelineEventBlock
        event={event}
        source={eventsById.get(event.id)}
        allDay={allDay}
        narrow={view === "week"}
        timezone={resolvedTimezone}
        timeFormat={timeFormat}
        onEventPress={handlePressEvent}
        onEventAction={handleEventAction}
      />
    ),
    [eventsById, handleEventAction, handlePressEvent, resolvedTimezone, timeFormat, view],
  );

  const renderEvent = useCallback(
    (event: PackedEvent) => renderEventBlock(event, false),
    [renderEventBlock],
  );

  const renderAllDayEvent = useCallback(
    (event: PackedAllDayEvent) => renderEventBlock(event, true),
    [renderEventBlock],
  );

  useImperativeHandle(
    ref,
    () => ({
      goToDate: (date, options) => {
        const key = toKitInitialDate(toKitPageDate(view, date));
        lastDateKeyRef.current = key;
        calendarRef.current?.goToDate({
          date: key,
          animatedDate: options?.animated ?? true,
          hourScroll: false,
          animatedHour: false,
        });
        if (options?.hourScroll) {
          calendarRef.current?.goToHour(
            scrollHour(date),
            options?.animated ?? true,
          );
        }
      },
      goToNextPage: (animated = true) => {
        calendarRef.current?.goToNextPage(animated);
      },
      goToPrevPage: (animated = true) => {
        calendarRef.current?.goToPrevPage(animated);
      },
    }),
    [scrollHour, view],
  );

  useLayoutEffect(() => {
    if (isDraggingRef.current) {
      return;
    }

    const key = toKitInitialDate(toKitPageDate(view, selectedDate));
    if (key === lastDateKeyRef.current) {
      return;
    }
    lastDateKeyRef.current = key;
    calendarRef.current?.goToDate({
      date: key,
      animatedDate: true,
      hourScroll: false,
    });
  }, [isDraggingRef, selectedDate, view]);

  const timeline = (
    <View style={styles.container}>
      <CalendarContainer
        // The kit reads the hour height only when it mounts.
        key={`${view}-${hourHeight}`}
        ref={calendarRef}
        events={kitEvents}
        numberOfDays={KIT_NUMBER_OF_DAYS[view]}
        scrollByDay={kitScrollByDay(view)}
        firstDay={toKitFirstDay(weekStartDay) as WeekdayNumbers}
        timeZone={resolvedTimezone}
        initialDate={initialDate}
        theme={kitTheme}
        unavailableHours={dayShadeRegions}
        hourWidth={toKitHourWidth(timeFormat) * textScale}
        start={0}
        end={1440}
        timeInterval={60}
        timeIntervalHeight={hourHeight}
        initialTimeIntervalHeight={hourHeight}
        minTimeIntervalHeight={hourHeight}
        maxTimeIntervalHeight={hourHeight}
        minRegularEventMinutes={timelineMinEventMinutes(hourHeight / textScale)}
        useAllDayEvent
        rightEdgeSpacing={TIMELINE_EVENT_INSET * 2}
        overlapEventsSpacing={2}
        showWeekNumber={false}
        allowHorizontalSwipe={swipeEnabled}
        allowPinchToZoom={false}
        allowDragToEdit
        allowDragToCreate
        dragToCreateMode="date-time"
        defaultDuration={defaultEventDuration}
        dragStep={KIT_DRAG_STEP_MINUTES}
        useHaptic
        scrollToNow={false}
        isLoading={isLoading}
        onChange={handleChange}
        onDateChanged={handleDateChanged}
        onPressEvent={handlePressEvent}
        onPressBackground={handlePressBackground}
        onPressDayNumber={handlePressDayNumber}
        onDragEventStart={handleDragEventStart}
        onDragEventEnd={handleDragEventEnd}
        selectedEvent={selectedEvent}
        onDragSelectedEventEnd={handleResizeEnd}
        onDragCreateEventStart={handleDragCreateStart}
        onDragCreateEventEnd={handleDragCreateEnd}
      >
        <CalendarHeader
          dayBarHeight={56 * textScale}
          eventMinMinutes={allDayRowMinutes}
          eventMaxMinutes={allDayRowMinutes}
          eventInitialMinutes={allDayRowMinutes}
          renderEvent={renderAllDayEvent}
        />
        <CalendarBody
          hourFormat={toKitHourFormat(timeFormat)}
          renderHour={renderTimelineHour}
          renderCustomHorizontalLine={renderTimelineHourLine}
          showNowIndicator
          initialScrollY={scrollHour(selectedDate) * hourHeight}
          bounces={false}
          renderEvent={renderEvent}
          renderDraggingEvent={renderDraggingEvent}
          renderDraggableEvent={renderSelectedEvent}
        />
      </CalendarContainer>
    </View>
  );

  return <TimelineHourHeightContext value={hourHeight}>{timeline}</TimelineHourHeightContext>;
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  } satisfies ViewStyle,
  hourLine: {
    height: StyleSheet.hairlineWidth,
  } satisfies ViewStyle,
});
