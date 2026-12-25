import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { TimeFormat } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useUserWeekStartDay } from "@workspace/native-core/hooks/use-user-week-start-day";
import { SheetButton } from "@workspace/native-core/components/sheet/SheetSections";
import { CalendarGrid } from "./CalendarGrid";
import { PickerSheet } from "./PickerSheet";
import { TimeWheelPicker } from "./TimeWheelPicker";

/** Drawer that picks a day from a month grid or a time from a wheel, both as local wall-clock dates. */
export function DateTimePickerSheet({
  visible,
  mode,
  title,
  value,
  minDate,
  maxDate,
  timeFormat,
  bottomInset,
  onPickDay,
  onPickTime,
  onClose,
}: {
  visible: boolean;
  mode: "day" | "time";
  title: string;
  value: Date;
  minDate?: Date;
  maxDate?: Date;
  timeFormat: TimeFormat;
  bottomInset: number;
  onPickDay: (day: Date) => void;
  onPickTime: (time: Date) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const weekStartDay = useUserWeekStartDay();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <PickerSheet
      visible={visible}
      onClose={onClose}
      title={title}
      theme={theme}
      bottomInset={bottomInset}
      maxHeightRatio={0.7}
    >
      <View style={styles.body}>
        {mode === "day" ? (
          <CalendarGrid
            key={title}
            selectedDate={value}
            onSelect={onPickDay}
            minDate={minDate}
            maxDate={maxDate}
            weekStartDay={weekStartDay ?? 1}
            theme={theme}
          />
        ) : (
          <>
            <TimeWheelPicker
              key={title}
              value={value}
              onChange={onPickTime}
              timeFormat={timeFormat}
              accessibilityLabel={title}
            />
            <View style={styles.actions}>
              <SheetButton label="Done" onPress={onClose} />
            </View>
          </>
        )}
      </View>
    </PickerSheet>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    body: {
      paddingHorizontal: theme.spacing["4"],
      paddingBottom: theme.spacing["2"],
    },
    actions: {
      marginTop: theme.spacing["4"],
    },
  });
}
