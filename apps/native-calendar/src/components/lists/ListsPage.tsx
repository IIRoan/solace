import React, { useMemo, type ComponentProps } from "react";
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeHideDone } from "../../hooks/use-lists";
import type { ListsPageState } from "../../hooks/use-lists-page";
import { CalendarTopToolbar } from "../calendar/CalendarTopToolbar";
import { ListsBoardPage } from "./ListsBoardPage";
import { ListsSheet } from "./ListsSheet";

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

function ListsLayer({ lists }: { lists: ListsPageState }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const fade = useFadeInAfterPaint(180);
  return (
    <Animated.View style={[styles.layer, fade]}>
      <ListsBoardPage text={lists.text} onAdded={() => lists.setText("")} onOpenIdea={lists.openIdea} />
    </Animated.View>
  );
}

/** The Lists page laid over the calendar in its card, so switching back finds the calendar as it was. */
export function ListsPageLayer({ lists }: { lists: ListsPageState }) {
  return lists.shown ? <ListsLayer lists={lists} /> : null;
}

/** The drawer an idea or Lists settings opens in. */
export function ListsPageSheet({ lists }: { lists: ListsPageState }) {
  if (!lists.enabled) return null;
  return <ListsSheet root={lists.sheet.root} openCount={lists.sheet.count} visible={lists.sheet.open} onDismiss={lists.closeSheet} />;
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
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
