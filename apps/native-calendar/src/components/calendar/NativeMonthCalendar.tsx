import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { addMonths, differenceInCalendarMonths, startOfMonth } from "date-fns";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type WithSpringConfig,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  formatCalendarDayKey,
  formatCalendarMonthKey,
  getCalendarWeekNumber,
  getWeekdayLabels,
  getWorkingDayShade,
  isSamePickerDay,
  resolveTimezone,
  utcToPickerDate,
  type DecoratedCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { rubberBandPagerPosition } from "@/components/sidebar-mini-calendar-pager";
import { getMiniCalendarSwipeTarget } from "@/components/sidebar-mini-calendar-utils";
import { describeAgendaEvent } from "./agenda-view-utils";
import {
  buildMonthPages,
  describeMonthDay,
  formatMonthChipTime,
  getMonthChipCapacity,
  getMonthChipSize,
  getMonthDayChipLayout,
  getWeekNumberWidth,
} from "./month-view-utils";
import {
  GRID_TEXT_MAX_SCALE,
  useCalendarTextScale,
  useGridLineHeightScale,
} from "./use-calendar-text-scale";
import { useCurrentDateTime } from "./useCurrentDateTime";

/** One month rendered on each side of the visible page. */
const MONTH_WINDOW_RADIUS = 1;
const VELOCITY_COMMIT = 600;
const FLICK_MOMENTUM_SECONDS = 0.16;
const RUBBER_BAND_FACTOR = 0.3;
const PAGE_SPRING: WithSpringConfig = { damping: 30, stiffness: 320, mass: 0.8 };
const WEEKDAY_HEADER_HEIGHT = 24;
/** Fixed anchor for absolute month page indexes. */
const PAGE_EPOCH_MONTH = new Date(2000, 0, 1);

function getMonthPageIndex(date: Date): number {
  return differenceInCalendarMonths(startOfMonth(date), PAGE_EPOCH_MONTH);
}

export type NativeMonthCalendarHandle = {
  goToNextPage: () => void;
  goToPrevPage: () => void;
};

interface NativeMonthCalendarProps {
  selectedDate: Date;
  events: DecoratedCalendarEvent[];
  timezone: string;
  weekStartDay: number;
  workingDays: readonly number[];
  timeFormat: TimeFormat;
  showWeekNumbers: boolean;
  /** Smaller event chips, so more of them fit in a day; the whole day is then the only thing to tap. */
  compact: boolean;
  isLoading?: boolean;
  onDayPress: (date: Date) => void;
  onCreateAtDay: (date: Date) => void;
  onEventPress: (eventId: string) => void;
  onMonthChange: (monthDate: Date) => void;
  ref?: Ref<NativeMonthCalendarHandle>;
}

interface MonthPageModel {
  key: string;
  monthDate: Date;
  weeks: Date[][];
  eventsByDay: Map<string, DecoratedCalendarEvent[]>;
}

interface MonthPageProps {
  page: MonthPageModel;
  isActive: boolean;
  width: number;
  height: number;
  selectedDate: Date;
  today: Date;
  timeFormat: TimeFormat;
  timezone: string;
  workingDays: readonly number[];
  showWeekNumbers: boolean;
  compact: boolean;
  onDayPress: (date: Date) => void;
  onCreateAtDay: (date: Date) => void;
  onEventPress: (eventId: string) => void;
  theme: ThemeTokens;
  styles: ReturnType<typeof createStyles>;
  textScale: number;
}

const MonthPage = memo(function MonthPage({
  page,
  isActive,
  width,
  height,
  selectedDate,
  today,
  timeFormat,
  timezone,
  workingDays,
  showWeekNumbers,
  compact,
  onDayPress,
  onCreateAtDay,
  onEventPress,
  theme,
  styles,
  textScale,
}: MonthPageProps) {
  const chipCapacity = getMonthChipCapacity(
    Math.floor((height - WEEKDAY_HEADER_HEIGHT) / page.weeks.length),
    textScale,
    compact,
  );

  return (
    <View
      style={{ width, height }}
      accessibilityElementsHidden={!isActive}
      importantForAccessibility={isActive ? "auto" : "no-hide-descendants"}
    >
      {page.weeks.map((week) => (
        <View key={formatCalendarDayKey(week[0] ?? page.monthDate)} style={styles.weekRow}>
          {showWeekNumbers && (
            <WeekNumberCell weekStart={week[0] ?? page.monthDate} pageWidth={width} textScale={textScale} styles={styles} />
          )}
          {week.map((day) => {
            const inMonth = day.getMonth() === page.monthDate.getMonth();
            const isToday = isSamePickerDay(day, today);
            const isSelected = inMonth && isSamePickerDay(day, selectedDate);
            const shade = inMonth
              ? getWorkingDayShade(day.getDay(), workingDays)
              : null;
            const dayEvents =
              page.eventsByDay.get(formatCalendarDayKey(day)) ?? [];
            const { visible, hiddenCount } = getMonthDayChipLayout(
              dayEvents,
              chipCapacity,
            );

            return (
              <Pressable
                key={formatCalendarDayKey(day)}
                onPress={() => onDayPress(day)}
                onLongPress={() => onCreateAtDay(day)}
                delayLongPress={400}
                style={({ pressed }) => [
                  styles.dayCell,
                  shade === "workday" && {
                    backgroundColor: theme.colors.calendarWorkday,
                  },
                  shade === "weekend" && {
                    backgroundColor: theme.colors.calendarWeekend,
                  },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={describeMonthDay(day, isToday, dayEvents.length)}
                accessibilityState={{ selected: isSelected }}
              >
                <View
                  style={[
                    styles.dayNumberContainer,
                    isToday && styles.todayDayNumberContainer,
                    isSelected && styles.selectedDayNumberContainer,
                  ]}
                >
                  <Text
                    style={[
                      styles.dayNumberText,
                      !inMonth && styles.outsideMonthDayNumberText,
                      isToday && styles.todayDayNumberText,
                      isSelected && styles.selectedDayNumberText,
                    ]}
                    maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
                  >
                    {day.getDate()}
                  </Text>
                </View>
                {visible.map((event) => {
                  const colors = resolveEventBlockColor(event.color, theme);
                  // Larger text leaves a chip room for the title alone.
                  const time =
                    textScale > 1
                      ? ""
                      : formatMonthChipTime(event, day, timeFormat, timezone);
                  const label = (
                    <Text
                      style={[styles.chipText, { color: colors.fg }]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
                    >
                      {time ? `${time}  ${event.title}` : event.title}
                    </Text>
                  );
                  if (compact) {
                    return (
                      <View key={event.id} style={[styles.chip, { backgroundColor: colors.bg }]}>
                        {label}
                      </View>
                    );
                  }
                  return (
                    <Pressable
                      key={event.id}
                      onPress={() => onEventPress(event.id)}
                      style={[styles.chip, { backgroundColor: colors.bg }]}
                      accessibilityRole="button"
                      accessibilityLabel={event.title}
                      accessibilityValue={{
                        text: describeAgendaEvent(event, day, timeFormat, timezone),
                      }}
                    >
                      {label}
                    </Pressable>
                  );
                })}
                {hiddenCount > 0 && (
                  <Text
                    style={styles.moreText}
                    numberOfLines={1}
                    maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
                  >
                    +{hiddenCount} more
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
});

function WeekNumberCell({
  weekStart,
  pageWidth,
  textScale,
  styles,
}: {
  weekStart: Date;
  pageWidth: number;
  textScale: number;
  styles: MonthPageProps["styles"];
}) {
  const week = getCalendarWeekNumber(weekStart);
  return (
    <View
      accessible
      accessibilityLabel={`Week ${week}`}
      style={[styles.weekNumberCell, { width: getWeekNumberWidth(pageWidth, textScale) }]}
    >
      <Text
        style={styles.weekNumberText}
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}
      >
        {week}
      </Text>
    </View>
  );
}

export function NativeMonthCalendar({
  selectedDate,
  events,
  timezone,
  weekStartDay,
  workingDays,
  timeFormat,
  showWeekNumbers,
  compact,
  isLoading = false,
  onDayPress,
  onCreateAtDay,
  onEventPress,
  onMonthChange,
  ref,
}: NativeMonthCalendarProps) {
  const { theme } = useTheme();
  const textScale = useCalendarTextScale();
  const lineScale = useGridLineHeightScale();
  const styles = useMemo(
    () => createStyles(theme, textScale, lineScale, compact),
    [compact, lineScale, textScale, theme],
  );
  const resolvedTimezone = resolveTimezone(timezone);
  const now = useCurrentDateTime();

  const today = useMemo(
    () => utcToPickerDate(now, resolvedTimezone),
    [now, resolvedTimezone],
  );

  const committedIndex = getMonthPageIndex(selectedDate);
  const [pageSize, setPageSize] = useState({ width: 1, height: 1 });

  const pageWidthShared = useSharedValue(1);
  const pageIndex = useSharedValue(committedIndex);
  const committedIndexShared = useSharedValue(committedIndex);
  const dragStartPageIndex = useSharedValue(committedIndex);
  // Index the pager is already animating toward, so the commit re-render doesn't snap it.
  const animatingToIndexRef = useRef<number | null>(null);

  useEffect(() => {
    committedIndexShared.set(committedIndex);
    if (animatingToIndexRef.current === committedIndex) {
      animatingToIndexRef.current = null;
      return;
    }
    cancelAnimation(pageIndex);
    pageIndex.set(committedIndex);
  }, [committedIndex, committedIndexShared, pageIndex]);

  const commitToIndex = useCallback(
    (index: number) => {
      animatingToIndexRef.current = index;
      committedIndexShared.set(index);
      onMonthChange(addMonths(selectedDate, index - committedIndex));
    },
    [committedIndex, committedIndexShared, onMonthChange, selectedDate],
  );

  const stepMonth = useCallback(
    (delta: 1 | -1) => {
      const target = committedIndexShared.get() + delta;
      cancelAnimation(pageIndex);
      pageIndex.set(withSpring(target, PAGE_SPRING));
      commitToIndex(target);
    },
    [commitToIndex, committedIndexShared, pageIndex],
  );

  useImperativeHandle(
    ref,
    () => ({
      goToNextPage: () => stepMonth(1),
      goToPrevPage: () => stepMonth(-1),
    }),
    [stepMonth],
  );

  const pages = useMemo(
    () => buildMonthPages(
      addMonths(PAGE_EPOCH_MONTH, committedIndex),
      MONTH_WINDOW_RADIUS,
      events,
      weekStartDay,
      resolvedTimezone,
    ),
    [committedIndex, events, resolvedTimezone, weekStartDay],
  );

  // While a new month loads, the events of the one before it are still here.
  const shownMonth = pages[MONTH_WINDOW_RADIUS];
  const shownMonthHasEvents = !!shownMonth?.weeks
    .flat()
    .some((day) => shownMonth.eventsByDay.has(formatCalendarDayKey(day)));

  const dayLabels = useMemo(
    () => getWeekdayLabels(weekStartDay, "EEE"),
    [weekStartDay],
  );

  useEffect(() => {
    pageWidthShared.set(pageSize.width);
  }, [pageSize.width, pageWidthShared]);

  const handleGridLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setPageSize((previous) =>
      Math.abs(previous.width - width) > 0.5 ||
      Math.abs(previous.height - height) > 0.5
        ? { width: Math.max(1, width), height: Math.max(1, height) }
        : previous,
    );
  }, []);

  const monthSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-14, 14])
        .onBegin(() => {
          "worklet";
          cancelAnimation(pageIndex);
          dragStartPageIndex.set(pageIndex.get());
        })
        .onUpdate((event) => {
          "worklet";
          const width = pageWidthShared.get();
          if (width <= 1) return;
          const committed = committedIndexShared.get();
          pageIndex.set(
            rubberBandPagerPosition(
              dragStartPageIndex.get() - event.translationX / width,
              committed - MONTH_WINDOW_RADIUS,
              committed + MONTH_WINDOW_RADIUS,
              RUBBER_BAND_FACTOR,
            ),
          );
        })
        .onEnd((event) => {
          "worklet";
          const width = pageWidthShared.get();
          const committed = committedIndexShared.get();
          if (width <= 1) {
            pageIndex.set(withSpring(committed, PAGE_SPRING));
            return;
          }

          const target = getMiniCalendarSwipeTarget({
            startIndex: dragStartPageIndex.get(),
            currentIndex: pageIndex.get(),
            translationX: event.translationX,
            velocityX: event.velocityX,
            pageWidth: width,
            minIndex: committed - MONTH_WINDOW_RADIUS,
            maxIndex: committed + MONTH_WINDOW_RADIUS,
            commitVelocity: VELOCITY_COMMIT,
            momentumSeconds: FLICK_MOMENTUM_SECONDS,
          });

          if (target !== committed) {
            scheduleOnRN(commitToIndex, target);
          }

          pageIndex.set(
            withSpring(target, {
              ...PAGE_SPRING,
              velocity: -event.velocityX / width,
            }),
          );
        }),
    [
      commitToIndex,
      committedIndexShared,
      dragStartPageIndex,
      pageIndex,
      pageWidthShared,
    ],
  );

  const windowOffsetPx =
    (committedIndex - MONTH_WINDOW_RADIUS) * pageSize.width;
  const pagesAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -pageIndex.get() * pageWidthShared.get() }],
  }));

  return (
    <View style={styles.container}>
      <View style={styles.weekdaysRow}>
        {showWeekNumbers && (
          <View
            accessible
            accessibilityLabel="Week"
            style={[styles.weekNumberHeader, { width: getWeekNumberWidth(pageSize.width, textScale) }]}
          >
            <Text style={styles.weekNumberText} maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}>
              W
            </Text>
          </View>
        )}
        {dayLabels.map((label) => (
          <View key={label} style={styles.weekdayCell}>
            <Text style={styles.weekdayText} maxFontSizeMultiplier={GRID_TEXT_MAX_SCALE}>
              {label}
            </Text>
          </View>
        ))}
      </View>
      <GestureDetector gesture={monthSwipeGesture}>
        <View
          collapsable={false}
          style={styles.gridViewport}
          onLayout={handleGridLayout}
        >
          <Animated.View
            style={[
              styles.pagesStrip,
              { left: windowOffsetPx, width: pages.length * pageSize.width },
              pagesAnimatedStyle,
            ]}
          >
            {/* Drawn only once measured, so the grid never shows collapsed in the corner. */}
            {pageSize.width > 1 && pages.map((page) => (
              <MonthPage
                key={page.key}
                page={page}
                isActive={page.key === formatCalendarMonthKey(selectedDate)}
                width={pageSize.width}
                height={pageSize.height}
                selectedDate={selectedDate}
                today={today}
                timeFormat={timeFormat}
                timezone={resolvedTimezone}
                workingDays={workingDays}
                showWeekNumbers={showWeekNumbers}
                compact={compact}
                onDayPress={onDayPress}
                onCreateAtDay={onCreateAtDay}
                onEventPress={onEventPress}
                theme={theme}
                styles={styles}
                textScale={textScale}
              />
            ))}
          </Animated.View>
          {isLoading && !shownMonthHasEvents && (
            <View style={styles.loadingOverlay} pointerEvents="none">
              <ActivityIndicator color={theme.colors.mutedForeground} />
            </View>
          )}
        </View>
      </GestureDetector>
    </View>
  );
}

function createStyles(
  theme: ThemeTokens,
  textScale: number,
  lineScale: number,
  compact: boolean,
) {
  const chip = getMonthChipSize(compact);
  // A compact chip is only as tall as its text.
  const chipLineHeight = (compact ? chip.height : 13) * lineScale;
  const mutedThirty = theme.colors.mutedForeground + "4D";

  const view = {
    container: {
      flex: 1,
      backgroundColor: theme.colors.card,
    },
    weekdaysRow: {
      flexDirection: "row" as const,
      height: WEEKDAY_HEADER_HEIGHT * textScale,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    weekdayCell: {
      flex: 1,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    weekNumberHeader: {
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    weekNumberCell: {
      height: 24 * textScale,
      marginTop: 2,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    gridViewport: {
      flex: 1,
      overflow: "hidden" as const,
    },
    pagesStrip: {
      flexDirection: "row" as const,
    },
    weekRow: {
      flex: 1,
      flexDirection: "row" as const,
    },
    dayCell: {
      flex: 1,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: theme.colors.border,
      paddingTop: 2,
      paddingHorizontal: 2,
      gap: chip.gap,
    },
    dayNumberContainer: {
      width: 24 * textScale,
      height: 24 * textScale,
      borderRadius: 8,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      alignSelf: "center" as const,
    },
    todayDayNumberContainer: {
      backgroundColor: theme.colors.primaryBase,
    },
    selectedDayNumberContainer: {
      borderWidth: 1.5,
      borderColor: theme.colors.primaryBase,
    },
    chip: {
      borderRadius: 5,
      paddingHorizontal: 4,
      height: chip.height * textScale,
      justifyContent: "center" as const,
    },
    pressed: {
      opacity: 0.7,
    },
    loadingOverlay: {
      position: "absolute" as const,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    weekdayText: {
      fontSize: 12,
      lineHeight: 16,
      color: theme.colors.mutedForeground,
      textAlign: "center" as const,
    },
    weekNumberText: {
      fontSize: 10,
      lineHeight: 16,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
      color: theme.colors.mutedForeground,
      textAlign: "center" as const,
    },
    dayNumberText: {
      fontSize: 13,
      color: theme.colors.foreground,
      textAlign: "center" as const,
    },
    outsideMonthDayNumberText: {
      color: mutedThirty,
    },
    todayDayNumberText: {
      color: theme.colors.primaryForeground,
      fontWeight: "700" as TextStyle["fontWeight"],
    },
    selectedDayNumberText: {
      fontWeight: "600" as TextStyle["fontWeight"],
    },
    chipText: {
      fontSize: 10,
      lineHeight: chipLineHeight,
      fontWeight: "500" as TextStyle["fontWeight"],
    },
    moreText: {
      fontSize: 10,
      lineHeight: chipLineHeight,
      color: theme.colors.mutedForeground,
      paddingHorizontal: 4,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
