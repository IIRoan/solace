import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type TextStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Feather } from "@expo/vector-icons";
// repo-rules-allow timezone-safe-calendar-code: format() renders the picker's local month-grid navigation state, never event instants.
import { format } from "date-fns";
import { afterPaint, comparePickerDays, getWeekdayLabels, utcToPickerDate } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { buildCalendarGridWeeks } from "./calendar-grid-utils";

const MONTH_SLIDE = { duration: 220, easing: Easing.out(Easing.cubic) };
const MONTH_SETTLE = { damping: 26, stiffness: 260 };
const MONTH_SWIPE_SHARE = 0.25;
const MONTH_SWIPE_VELOCITY = 500;

export function CalendarGrid({
  selectedDate,
  onSelect,
  minDate,
  maxDate,
  weekStartDay,
  theme,
}: {
  selectedDate: Date;
  onSelect: (date: Date) => void;
  minDate?: Date;
  maxDate?: Date;
  weekStartDay: number;
  theme: ThemeTokens;
}) {
  const timezone = useUserTimezone();
  const [viewMonth, setViewMonth] = useState(
    new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
  );

  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();

  const weeks = buildCalendarGridWeeks(viewMonth, weekStartDay);
  const dayHeaders = getWeekdayLabels(weekStartDay, "EEEEEE");

  const width = useSharedValue(0);
  const offset = useSharedValue(0);
  const enteringFrom = useRef(0);
  const weeksStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.get() }] }));

  const showMonth = (step: number) => {
    enteringFrom.current = step;
    setViewMonth((current) => new Date(current.getFullYear(), current.getMonth() + step, 1));
  };
  // The old month has slid out; the new one waits on the far side and slides in once it has painted.
  useEffect(() => {
    const step = enteringFrom.current;
    if (!step) return;
    enteringFrom.current = 0;
    offset.set(step * width.get());
    return afterPaint(() => offset.set(withTiming(0, MONTH_SLIDE)));
  }, [viewMonth, offset, width]);

  const slideTo = (step: number) => {
    "worklet";
    offset.set(
      withTiming(-step * width.get(), MONTH_SLIDE, (finished) => {
        if (finished) scheduleOnRN(showMonth, step);
      }),
    );
  };
  const prevMonth = () => slideTo(-1);
  const nextMonth = () => slideTo(1);

  const swipe = Gesture.Pan()
    .activeOffsetX([-12, 12])
    .failOffsetY([-12, 12])
    .onUpdate((event) => {
      "worklet";
      offset.set(event.translationX);
    })
    .onEnd((event) => {
      "worklet";
      const fling = Math.abs(event.velocityX) > MONTH_SWIPE_VELOCITY ? Math.sign(event.velocityX) : 0;
      const dragged = Math.abs(event.translationX) > width.get() * MONTH_SWIPE_SHARE ? Math.sign(event.translationX) : 0;
      const step = -(fling || dragged);
      if (step) slideTo(step);
      else offset.set(withSpring(0, MONTH_SETTLE));
    });

  const monthLabel = format(viewMonth, "MMMM yyyy");

  const isSelected = (day: number) =>
    day === selectedDate.getDate() &&
    month === selectedDate.getMonth() &&
    year === selectedDate.getFullYear();

  const isDisabled = (day: number) => {
    const date = new Date(year, month, day);
    return (
      (minDate !== undefined && comparePickerDays(date, minDate) < 0) ||
      (maxDate !== undefined && comparePickerDays(date, maxDate) > 0)
    );
  };

  const today = utcToPickerDate(new Date(), timezone);
  const isToday = (day: number) =>
    day === today.getDate() &&
    month === today.getMonth() &&
    year === today.getFullYear();

  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 4,
        }}
      >
        <Pressable
          onPress={prevMonth}
          hitSlop={12}
          style={{ padding: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Previous month"
        >
          <Feather
            name="chevron-left"
            size={18}
            color={theme.colors.foreground}
          />
        </Pressable>
        <Text
          style={{
            fontSize: theme.typography.fontSize.sm.size,
            fontWeight: theme.typography.fontWeight
              .semibold as TextStyle["fontWeight"],
            color: theme.colors.foreground,
          }}
        >
          {monthLabel}
        </Text>
        <Pressable
          onPress={nextMonth}
          hitSlop={12}
          style={{ padding: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Next month"
        >
          <Feather
            name="chevron-right"
            size={18}
            color={theme.colors.foreground}
          />
        </Pressable>
      </View>

      <View style={{ flexDirection: "row" }}>
        {dayHeaders.map((d) => (
          <View
            key={d}
            style={{ flex: 1, alignItems: "center", paddingVertical: 4 }}
          >
            <Text
              style={{
                fontSize: theme.typography.fontSize.xs.size,
                color: theme.colors.mutedForeground,
                fontWeight: theme.typography.fontWeight
                  .medium as TextStyle["fontWeight"],
              }}
            >
              {d}
            </Text>
          </View>
        ))}
      </View>

      <View style={{ overflow: "hidden" }} onLayout={(event) => width.set(event.nativeEvent.layout.width)}>
        <GestureDetector gesture={swipe}>
          <Animated.View style={[{ gap: 8 }, weeksStyle]}>
            {weeks.map((week) => (
              <View key={week.key} style={{ flexDirection: "row" }}>
                {week.cells.map(({ key, day }) => {
                  if (day === null) return <View key={key} style={{ flex: 1 }} />;
                  const selected = isSelected(day);
                  const disabled = isDisabled(day);
                  const todayDay = isToday(day);
                  return (
                    <Pressable
                      key={key}
                      accessibilityRole="button"
                      accessibilityLabel={`${format(new Date(year, month, day), "MMMM d, yyyy")}${todayDay ? ", today" : ""}`}
                      accessibilityState={{ selected, disabled }}
                      style={{
                        flex: 1,
                        alignItems: "center",
                        justifyContent: "center",
                        paddingVertical: 8,
                        borderRadius: theme.borderRadius.full,
                        backgroundColor: selected
                          ? theme.colors.primaryBase
                          : "transparent",
                        opacity: disabled ? 0.3 : 1,
                      }}
                      onPress={() => {
                        if (!disabled) onSelect(new Date(year, month, day));
                      }}
                      disabled={disabled}
                    >
                      <Text
                        style={{
                          fontSize: theme.typography.fontSize.sm.size,
                          fontWeight:
                            selected || todayDay
                              ? (theme.typography.fontWeight
                                  .semibold as TextStyle["fontWeight"])
                              : (theme.typography.fontWeight
                                  .normal as TextStyle["fontWeight"]),
                          color: selected
                            ? theme.colors.primaryForeground
                            : todayDay
                              ? theme.colors.primaryBase
                              : theme.colors.foreground,
                        }}
                      >
                        {day}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </Animated.View>
        </GestureDetector>
      </View>
    </View>
  );
}
