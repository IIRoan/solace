import { memo, useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
  type SectionListRenderItemInfo,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  buildAgendaSections,
  formatPickerDate,
  isCancelledCalendarEvent,
  isSamePickerDay,
  resolveTimezone,
  utcToPickerDate,
  type AgendaDaySection,
  type DecoratedCalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveCalendarSwatchColor } from "@/lib/calendar-color-utils";
import { isUnsavedEvent } from "@/lib/optimistic-events";
import {
  describeAgendaEvent,
  formatAgendaEventSubtitle,
  formatAgendaEventTime,
  formatAgendaSectionHeader,
} from "./agenda-view-utils";
import { useCalendarTextScale } from "./use-calendar-text-scale";
import { useCurrentDateTime } from "./useCurrentDateTime";

/** Titles grow without limit; the day and time columns beside them stop here so the title keeps its room. */
const AGENDA_COLUMN_MAX_SCALE = 1.6;

interface NativeAgendaViewProps {
  selectedDate: Date;
  events: DecoratedCalendarEvent[];
  timezone: string;
  timeFormat: TimeFormat;
  /** Less room around each day and event. */
  compact: boolean;
  isLoading?: boolean;
  onRefresh: () => Promise<unknown>;
  onEventPress: (eventId: string) => void;
}

interface AgendaStyleProps {
  theme: ThemeTokens;
  styles: ReturnType<typeof createStyles>;
}

const AgendaSectionHeader = memo(function AgendaSectionHeader({
  date,
  isToday,
  styles,
}: {
  date: Date;
  isToday: boolean;
  styles: AgendaStyleProps["styles"];
}) {
  const header = formatAgendaSectionHeader(date);

  return (
    <View
      style={styles.sectionHeader}
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${isToday ? "Today, " : ""}${formatPickerDate(date, "EEEE d MMMM")}`}
    >
      <Text
        style={isToday ? styles.weekdayToday : styles.weekday}
        maxFontSizeMultiplier={AGENDA_COLUMN_MAX_SCALE}
      >
        {header.weekday}
      </Text>
      <View style={isToday ? styles.todayPill : undefined}>
        <Text
          style={isToday ? styles.dayNumberToday : styles.dayNumber}
          maxFontSizeMultiplier={AGENDA_COLUMN_MAX_SCALE}
        >
          {header.day}
        </Text>
      </View>
      <Text style={styles.monthLabel} maxFontSizeMultiplier={AGENDA_COLUMN_MAX_SCALE}>
        {isToday ? "Today" : header.month}
      </Text>
    </View>
  );
});

const AgendaEventRow = memo(function AgendaEventRow({
  event,
  sectionDay,
  timeFormat,
  timezone,
  onEventPress,
  theme,
  styles,
}: AgendaStyleProps & {
  event: DecoratedCalendarEvent;
  sectionDay: Date;
  timeFormat: TimeFormat;
  timezone: string;
  onEventPress: (eventId: string) => void;
}) {
  const time = formatAgendaEventTime(event, sectionDay, timeFormat, timezone);
  const subtitle = formatAgendaEventSubtitle(event, timezone);
  const titleStyle = isCancelledCalendarEvent(event)
    ? styles.cancelledTitle
    : styles.eventTitle;
  const handlePress = useCallback(
    () => onEventPress(event.id),
    [event.id, onEventPress],
  );

  return (
    <Pressable
      testID={isUnsavedEvent(event) ? "calendar-pending-event" : "calendar-saved-event"}
      onPress={handlePress}
      style={({ pressed }) => (pressed ? styles.eventRowPressed : styles.eventRow)}
      accessibilityRole="button"
      accessibilityLabel={event.title}
      accessibilityValue={{
        text: describeAgendaEvent(event, sectionDay, timeFormat, timezone),
      }}
    >
      <View style={styles.timeColumn}>
        <Text
          style={time.start === "All day" || time.start === "Until" ? styles.allDayLabel : styles.timeStart}
          numberOfLines={1}
          maxFontSizeMultiplier={AGENDA_COLUMN_MAX_SCALE}
        >
          {time.start}
        </Text>
        {time.end !== "" && (
          <Text
            style={styles.timeEnd}
            numberOfLines={1}
            maxFontSizeMultiplier={AGENDA_COLUMN_MAX_SCALE}
          >
            {time.end}
          </Text>
        )}
      </View>
      <View
        style={[
          styles.eventDot,
          { backgroundColor: resolveCalendarSwatchColor(event.color, theme) },
        ]}
        accessibilityElementsHidden
      />
      <View style={styles.eventBody}>
        <Text style={titleStyle} numberOfLines={2}>
          {event.title}
        </Text>
        {subtitle ? (
          <Text style={styles.eventSubtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

type AgendaSection = AgendaDaySection<DecoratedCalendarEvent>;

export function NativeAgendaView({
  selectedDate,
  events,
  timezone,
  timeFormat,
  compact,
  isLoading = false,
  onRefresh,
  onEventPress,
}: NativeAgendaViewProps) {
  const { theme } = useTheme();
  const columnScale = useCalendarTextScale(AGENDA_COLUMN_MAX_SCALE);
  const styles = useMemo(
    () => createStyles(theme, columnScale, compact),
    [columnScale, compact, theme],
  );
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(() => {
    setRefreshing(true);
    const finish = () => setRefreshing(false);
    onRefresh().then(finish, finish);
  }, [onRefresh]);
  const resolvedTimezone = resolveTimezone(timezone);
  const now = useCurrentDateTime();

  const today = useMemo(
    () => utcToPickerDate(now, resolvedTimezone),
    [now, resolvedTimezone],
  );

  const sections = useMemo(
    () => buildAgendaSections(events, selectedDate, resolvedTimezone),
    [events, selectedDate, resolvedTimezone],
  );

  const renderSectionHeader = useCallback(
    ({ section }: { section: AgendaSection }) => (
      <AgendaSectionHeader
        date={section.date}
        isToday={isSamePickerDay(section.date, today)}
        styles={styles}
      />
    ),
    [styles, today],
  );

  const renderItem = useCallback(
    ({ item, section }: SectionListRenderItemInfo<DecoratedCalendarEvent, AgendaSection>) => (
      <AgendaEventRow
        event={item}
        sectionDay={section.date}
        timeFormat={timeFormat}
        timezone={resolvedTimezone}
        onEventPress={onEventPress}
        theme={theme}
        styles={styles}
      />
    ),
    [onEventPress, resolvedTimezone, styles, theme, timeFormat],
  );

  if (isLoading && sections.length === 0) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color={theme.colors.mutedForeground} />
      </View>
    );
  }

  return (
    <SectionList<DecoratedCalendarEvent, AgendaSection>
      style={styles.list}
      sections={sections}
      keyExtractor={agendaKeyExtractor}
      stickySectionHeadersEnabled
      contentContainerStyle={styles.listContent}
      renderSectionHeader={renderSectionHeader}
      renderItem={renderItem}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.mutedForeground}
        />
      }
      ListEmptyComponent={
        <View style={styles.centered}>
          <Feather
            name="calendar"
            size={32}
            color={theme.colors.mutedForeground}
          />
          <Text style={styles.emptyTitle}>No events found</Text>
          <Text style={styles.emptyBody}>
            There are no events scheduled for this time period.
          </Text>
        </View>
      }
    />
  );
}

function agendaKeyExtractor(event: DecoratedCalendarEvent): string {
  return event.id;
}

function createStyles(theme: ThemeTokens, columnScale: number, compact: boolean) {
  const eventRow: ViewStyle = {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing["3"],
    minHeight: compact ? 44 : 48,
    paddingVertical: theme.spacing[compact ? "1" : "2"],
    paddingHorizontal: theme.spacing["2"],
    borderRadius: 16,
  };
  const dayNumber: TextStyle = {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    color: theme.colors.foreground,
  };
  const weekday: TextStyle = {
    fontSize: 15,
    lineHeight: 20,
    color: theme.colors.mutedForeground,
  };
  const eventTitle: TextStyle = {
    fontSize: theme.typography.fontSize.base.size,
    lineHeight: 22,
    fontWeight: "500",
    color: theme.colors.foreground,
  };

  const view = {
    list: {
      flex: 1,
      backgroundColor: theme.colors.card,
    },
    listContent: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing["3"],
      paddingBottom: theme.spacing["8"],
    },
    centered: {
      flex: 1,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: theme.spacing["2"],
      padding: theme.spacing["8"],
      backgroundColor: theme.colors.card,
    },
    sectionHeader: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
      minHeight: compact ? 40 : 50,
      backgroundColor: theme.colors.card,
      paddingTop: theme.spacing[compact ? "1" : "2"],
      paddingBottom: compact ? 2 : theme.spacing["1"],
      paddingHorizontal: theme.spacing["2"],
    },
    todayPill: {
      minWidth: 34 * columnScale,
      height: 34 * columnScale,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: 11,
      backgroundColor: theme.colors.primaryBase,
    },
    eventRow,
    eventRowPressed: { ...eventRow, backgroundColor: theme.colors.muted },
    timeColumn: {
      width: 68 * columnScale,
      alignItems: "flex-end" as const,
      paddingTop: 2,
    },
    eventDot: {
      width: 11,
      height: 11,
      borderRadius: 4,
      marginTop: 6,
    },
    eventBody: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    dayNumber,
    dayNumberToday: {
      ...dayNumber,
      fontWeight: "700" as TextStyle["fontWeight"],
      color: theme.colors.primaryForeground,
    },
    weekday,
    weekdayToday: { ...weekday, color: theme.colors.foreground },
    monthLabel: {
      marginLeft: "auto" as const,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      fontWeight: "500" as TextStyle["fontWeight"],
      color: theme.colors.mutedForeground,
    },
    timeStart: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
      color: theme.colors.foreground,
    },
    timeEnd: {
      fontSize: theme.typography.fontSize.xs.size,
      lineHeight: theme.typography.fontSize.xs.lineHeight,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
      color: theme.colors.mutedForeground,
    },
    allDayLabel: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
    eventTitle,
    cancelledTitle: {
      ...eventTitle,
      textDecorationLine: "line-through" as const,
      color: theme.colors.mutedForeground,
    },
    eventSubtitle: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
    emptyTitle: {
      fontSize: theme.typography.fontSize.lg.size,
      lineHeight: theme.typography.fontSize.lg.lineHeight,
      fontWeight: "500" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
      textAlign: "center" as const,
    },
    emptyBody: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
      textAlign: "center" as const,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
