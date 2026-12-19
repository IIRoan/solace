import React, { useCallback, useMemo } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import type { NativeCalendarView } from "@/lib/calendar-views";
import { useCalendarView } from "@/providers/CalendarViewProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useDeferredSheetAction } from "@workspace/native-core/hooks/use-deferred-sheet-action";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { useUserWeekStartDay } from "@workspace/native-core/hooks/use-user-week-start-day";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import { SidebarMiniCalendar } from "@/components/SidebarMiniCalendar";
import { SheetButton, SheetScroll } from "@workspace/native-core/components/sheet/SheetSections";
import { CalendarDateBar } from "./CalendarDateBar";
import { CalendarViewToggle } from "./CalendarViewToggle";
import { resolveCalendarSwitcherDate } from "./view-switcher-utils";

interface CalendarDrawerSheetProps {
  visible: boolean;
  onDismiss: () => void;
  onTodayPress: () => void;
  onForwardPress: () => void;
  onBackwardPress: () => void;
}

/** Calendar drawer: mini month, view picker, page stepper, and a jump to today. */
export function CalendarDrawerSheet({
  visible,
  onDismiss,
  onTodayPress,
  onForwardPress,
  onBackwardPress,
}: CalendarDrawerSheetProps) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {
    activeView,
    currentDate,
    selectedDate,
    setActiveView,
    setCurrentDate,
    setSelectedDate,
  } = useCalendarView();
  const { runAfterClose, onCloseComplete } = useDeferredSheetAction(onDismiss);
  const resolvedTimezone = useUserTimezone();
  const weekStartDay = useUserWeekStartDay();

  const handleToday = useCallback(
    () => runAfterClose(onTodayPress),
    [onTodayPress, runAfterClose],
  );

  const handleDayPress = useCallback(
    (date: Date) =>
      runAfterClose(() => {
        setCurrentDate(date);
        setSelectedDate(date);
      }),
    [runAfterClose, setCurrentDate, setSelectedDate],
  );

  // The new view opens on the selected day, so the date bar must follow it before the kit reports its first page.
  const handleViewChange = useCallback(
    (view: NativeCalendarView) =>
      runAfterClose(() => {
        setCurrentDate(selectedDate);
        setActiveView(view);
      }),
    [runAfterClose, selectedDate, setActiveView, setCurrentDate],
  );

  return (
    <BottomSheet
      visible={visible}
      onDismiss={onDismiss}
      onCloseComplete={onCloseComplete}
      snapPoints={[0.72]}
    >
      <SheetScroll>
        <SidebarMiniCalendar
          weekStartDay={weekStartDay ?? 1}
          selectedDate={selectedDate}
          timezone={resolvedTimezone}
          onDayPress={handleDayPress}
        />

        <View style={styles.controls}>
          <View style={styles.toggle}>
            <CalendarViewToggle activeView={activeView} onViewChange={handleViewChange} />
          </View>
          <SheetButton label="Today" variant="secondary" onPress={handleToday} />
        </View>

        <CalendarDateBar
          activeView={activeView}
          currentDate={resolveCalendarSwitcherDate({
            view: activeView,
            currentDate,
            selectedDate,
          })}
          weekStartDay={weekStartDay ?? 1}
          timezone={resolvedTimezone}
          onForwardPress={onForwardPress}
          onBackwardPress={onBackwardPress}
        />
      </SheetScroll>
    </BottomSheet>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    controls: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
    },
    toggle: {
      flex: 1,
      minWidth: 0,
    },
  } satisfies Record<string, ViewStyle>);
}
