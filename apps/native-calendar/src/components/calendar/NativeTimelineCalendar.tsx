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
  type DraggingEventProps,
  type EventItem,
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
import { resolveEventBlockColor } from "../../lib/calendar-color-utils";
import {
  KIT_DRAG_STEP_MINUTES,
  KIT_HOUR_HEIGHT,
  KIT_INITIAL_HOUR,
  KIT_INITIAL_SCROLL_Y,
  KIT_NUMBER_OF_DAYS,
  kitBackgroundToCreateSlot,
  kitScrollByDay,
  parseKitVisibleDate,
  shouldSyncTimelineDate,
  fromKitPageDate,
  toKitDayShadeRegions,
  toKitEvent,
  toKitFirstDay,
  toKitHourFormat,
  toKitHourWidth,
  toKitInitialDate,
  toKitPageDate,
  type KitCreateSlot,
  type KitEventMove,
  type TimelineKitView,
} from "./calendar-kit-adapter";
import { TIMELINE_EVENT_INSET, TIMELINE_EVENT_RADIUS, toKitTheme } from "./calendar-kit-theme";
import { TimelineDraggingEvent } from "./TimelineDraggingEvent";
import { TimelineEventBlock } from "./TimelineEventBlock";
import { timelineMinEventMinutes } from "./timeline-event-content";
import { useTimelineDrag } from "./use-timeline-drag";

const TIMELINE_MIN_EVENT_MINUTES = timelineMinEventMinutes();

function renderTimelineHour(props: RenderHourProps) {
  return (
    <Text
      style={props.style}
      numberOfLines={1}
      ellipsizeMode="clip"
      allowFontScaling={false}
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
  const allDayRowMinutes = (theme.spacing["8"] / KIT_HOUR_HEIGHT) * 60;
  const kitTheme = useMemo(() => toKitTheme(theme, view), [theme, view]);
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

  const kitEvents = useMemo<EventItem[]>(
    () =>
      events.map((event) => {
        const colors = resolveEventBlockColor(event.color, theme);
        const kitEvent = toKitEvent(event, resolvedTimezone, {
          color: colors.bg,
          titleColor: colors.fg,
        });
        return {
          ...kitEvent,
          containerStyle:
            "date" in kitEvent.start
              ? {
                  borderRadius: TIMELINE_EVENT_RADIUS,
                  marginTop: theme.spacing["1"],
                  left: TIMELINE_EVENT_INSET,
                  right: -TIMELINE_EVENT_INSET,
                  paddingHorizontal: 0,
                  paddingVertical: 0,
                }
              : undefined,
        };
      }),
    [events, resolvedTimezone, theme],
  );

  const eventsById = useMemo(() => {
    const map = new Map<string, DecoratedCalendarEvent>();
    for (const event of events) {
      map.set(event.id, event);
    }
    return map;
  }, [events]);

  const {
    isDraggingRef,
    handleDragEventStart,
    handleDragEventEnd,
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

  const emitDate = useCallback(
    (value: string, committed: boolean) => {
      if (!shouldSyncTimelineDate(isDraggingRef.current)) {
        return;
      }

      const kitDate = parseKitVisibleDate(value, resolvedTimezone);
      const key = toKitInitialDate(kitDate);
      if (committed) {
        lastDateKeyRef.current = key;
      }
      onDateChange(fromKitPageDate(view, kitDate), committed);
    },
    [isDraggingRef, onDateChange, resolvedTimezone, view],
  );

  const handleChange = useCallback(
    (value: string) => {
      emitDate(value, false);
    },
    [emitDate],
  );

  const handleDateChanged = useCallback(
    (value: string) => {
      emitDate(value, true);
    },
    [emitDate],
  );

  const handlePressEvent = useCallback(
    (event: { id: string }) => {
      onEventPress(event.id);
    },
    [onEventPress],
  );

  const handlePressBackground = useCallback(
    (slot: DateOrDateTime) => {
      onTimeSlotPress(kitBackgroundToCreateSlot(slot, resolvedTimezone));
    },
    [onTimeSlotPress, resolvedTimezone],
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

  const renderEventBlock = useCallback(
    (event: PackedEvent | PackedAllDayEvent, allDay: boolean) => (
      <TimelineEventBlock
        event={event}
        source={eventsById.get(event.id)}
        allDay={allDay}
        narrow={view === "week"}
        timezone={resolvedTimezone}
        timeFormat={timeFormat}
        onEventPress={onEventPress}
      />
    ),
    [eventsById, onEventPress, resolvedTimezone, timeFormat, view],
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
            KIT_INITIAL_HOUR,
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
    [view],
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

  return (
    <View style={styles.container}>
      <CalendarContainer
        key={view}
        ref={calendarRef}
        events={kitEvents}
        numberOfDays={KIT_NUMBER_OF_DAYS[view]}
        scrollByDay={kitScrollByDay(view)}
        firstDay={toKitFirstDay(weekStartDay) as WeekdayNumbers}
        timeZone={resolvedTimezone}
        initialDate={initialDate}
        theme={kitTheme}
        unavailableHours={dayShadeRegions}
        hourWidth={toKitHourWidth(timeFormat)}
        start={0}
        end={1440}
        timeInterval={60}
        timeIntervalHeight={KIT_HOUR_HEIGHT}
        initialTimeIntervalHeight={KIT_HOUR_HEIGHT}
        minTimeIntervalHeight={KIT_HOUR_HEIGHT}
        maxTimeIntervalHeight={KIT_HOUR_HEIGHT}
        minRegularEventMinutes={TIMELINE_MIN_EVENT_MINUTES}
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
        onDragCreateEventStart={handleDragCreateStart}
        onDragCreateEventEnd={handleDragCreateEnd}
      >
        <CalendarHeader
          dayBarHeight={56}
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
          initialScrollY={KIT_INITIAL_SCROLL_Y}
          bounces={false}
          renderEvent={renderEvent}
          renderDraggingEvent={renderDraggingEvent}
        />
      </CalendarContainer>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  } satisfies ViewStyle,
  hourLine: {
    height: StyleSheet.hairlineWidth,
  } satisfies ViewStyle,
});
