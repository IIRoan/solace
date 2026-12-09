import React, { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { afterPaint } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeHideDone } from "../../hooks/use-lists";
import type { ListsPageState } from "../../hooks/use-lists-page";
import { CalendarTopToolbar } from "../calendar/CalendarTopToolbar";
import { ListsBoardPage } from "./ListsBoardPage";

type ToolbarProps = Omit<ComponentProps<typeof CalendarTopToolbar>, "lists">;

function ListsToolbar({ lists, ...toolbar }: ToolbarProps & { lists: ListsPageState }) {
  const done = useNativeHideDone();
  return (
    <CalendarTopToolbar
      {...toolbar}
      lists={{ doneHidden: done.hidden, doneCount: done.count, onToggleDone: done.toggle, onOpenSettings: lists.openSettings }}
    />
  );
}

/** The calendar screen's toolbar, or on the Lists page Hide Done and Lists settings in place of the month and calendars. */
export function CalendarScreenToolbar({ lists, ...toolbar }: ToolbarProps & { lists: ListsPageState }) {
  return lists.shown ? <ListsToolbar lists={lists} {...toolbar} /> : <CalendarTopToolbar {...toolbar} />;
}

const PUSH = { duration: 240, easing: Easing.out(Easing.cubic) };

/** The calendar's card with the Lists page beside it: both are pushed across together from the frame after the switch paints, and back the same way; the calendar stays mounted, so switching back finds it as it was. */
export function ListsCard({ lists, style, children }: { lists: ListsPageState; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const shown = lists.shown;
  // The page stays mounted until it has been pushed back out.
  const [present, setPresent] = useState(shown);
  if (shown && !present) setPresent(true);
  const width = useSharedValue(0);
  const progress = useSharedValue(shown ? 1 : 0);
  useEffect(
    () =>
      afterPaint(() => {
        progress.set(
          withTiming(shown ? 1 : 0, PUSH, (finished) => {
            if (finished && !shown) scheduleOnRN(setPresent, false);
          }),
        );
      }),
    [progress, shown],
  );
  const calendarPush = useAnimatedStyle(() => ({ transform: [{ translateX: -width.get() * progress.get() }] }));
  const listsPush = useAnimatedStyle(() => ({ transform: [{ translateX: width.get() * (1 - progress.get()) }] }));
  return (
    <View style={style} onLayout={(event) => width.set(event.nativeEvent.layout.width)}>
      <Animated.View
        style={[styles.calendar, calendarPush]}
        accessibilityElementsHidden={shown}
        importantForAccessibility={shown ? "no-hide-descendants" : "auto"}
      >
        {children}
      </Animated.View>
      {present ? (
        <Animated.View style={[styles.layer, listsPush]}>
          <ListsBoardPage text={lists.text} onAdded={() => lists.setText("")} onOpenIdea={lists.openIdea} />
        </Animated.View>
      ) : null}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    calendar: {
      flex: 1,
      minHeight: 0,
    },
    layer: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: theme.colors.card,
    },
  });
}
