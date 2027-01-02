import React, { memo, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { afterPaint } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeListCatCanPick, useNativeStageVisibility } from "@/hooks/use-lists";
import type { ListsPageState } from "@/hooks/use-lists-page";
import { CalendarTopToolbar } from "@/components/calendar/CalendarTopToolbar";
import { ListsBoardPage } from "./ListsBoardPage";

type ToolbarProps = Omit<ComponentProps<typeof CalendarTopToolbar>, "lists">;

function ListsToolbar({ lists, ...toolbar }: ToolbarProps & { lists: ListsPageState }) {
  const { hold, done } = useNativeStageVisibility();
  const canPick = useNativeListCatCanPick();
  return (
    <CalendarTopToolbar
      {...toolbar}
      lists={{ hold, done, onWakeCat: canPick ? lists.wakeCat : undefined, onOpenSearch: lists.openSearch, onOpenSettings: lists.openSettings }}
    />
  );
}

/** The calendar screen's toolbar, or on the Lists page Search, the cat, Hide On hold, Hide Done and Lists settings in place of the month and calendars. */
export function CalendarScreenToolbar({ lists, ...toolbar }: ToolbarProps & { lists: ListsPageState }) {
  return lists.shown ? <ListsToolbar lists={lists} {...toolbar} /> : <CalendarTopToolbar {...toolbar} />;
}

const Board = memo(ListsBoardPage);
const PUSH = { duration: 240, easing: Easing.out(Easing.cubic) };

/** The calendar's card with the Lists page beside it: both are pushed across together from the frame after the switch paints, and back the same way; both stay mounted, so each is ready as it was left. */
export function ListsCard({ lists, style, children }: { lists: ListsPageState; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const shown = lists.shown;
  // The Lists page waits offscreen beside the calendar, so its ideas load and its pictures decode before it is first shown.
  const [laidOut, setLaidOut] = useState(false);
  const width = useSharedValue(0);
  const progress = useSharedValue(shown ? 1 : 0);
  useEffect(() => afterPaint(() => progress.set(withTiming(shown ? 1 : 0, PUSH))), [progress, shown]);
  const calendarPush = useAnimatedStyle(() => ({ transform: [{ translateX: -width.get() * progress.get() }] }));
  const listsPush = useAnimatedStyle(() => ({ transform: [{ translateX: width.get() * (1 - progress.get()) }] }));
  return (
    <View
      style={style}
      onLayout={(event) => {
        width.set(event.nativeEvent.layout.width);
        setLaidOut(true);
      }}
    >
      <Animated.View
        style={[styles.calendar, calendarPush]}
        accessibilityElementsHidden={shown}
        importantForAccessibility={shown ? "no-hide-descendants" : "auto"}
      >
        {children}
      </Animated.View>
      {lists.enabled && laidOut ? (
        <Animated.View
          style={[styles.layer, listsPush]}
          pointerEvents={shown ? "auto" : "none"}
          accessibilityElementsHidden={!shown}
          importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
        >
          <Board text={lists.text} onAdded={lists.clearText} onOpenIdea={lists.openIdea} section={lists.section} onSectionChange={lists.setSection} />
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
