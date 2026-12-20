import React, { useMemo } from "react";
import { Pressable, StyleSheet, View, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { listEpisodeProgress, type ListItemContent } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

export type EpisodeStep = (delta: -1 | 1) => void;

export function ListEpisodeButtons({ content, onStep }: { content: ListItemContent; onStep: EpisodeStep }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { canAdd, canRemove } = listEpisodeProgress(content);
  return (
    <View style={styles.group}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`One less episode of ${content.title}`}
        accessibilityState={{ disabled: !canRemove }}
        disabled={!canRemove}
        onPress={() => onStep(-1)}
        style={({ pressed }) => [styles.button, (pressed || !canRemove) && styles.dim]}
      >
        <Feather name="minus" size={18} color={theme.colors.foreground} />
      </Pressable>
      <View style={styles.divider} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`One more episode of ${content.title}`}
        accessibilityState={{ disabled: !canAdd }}
        disabled={!canAdd}
        onPress={() => onStep(1)}
        style={({ pressed }) => [styles.button, (pressed || !canAdd) && styles.dim]}
      >
        <Feather name="plus" size={18} color={theme.colors.primaryBase} />
      </Pressable>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    group: {
      minWidth: 89,
      flexDirection: "row",
      alignItems: "center",
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.background,
    },
    button: {
      flex: 1,
      minWidth: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    divider: { width: StyleSheet.hairlineWidth, height: 16, backgroundColor: theme.colors.border },
    dim: { opacity: 0.4 },
  } satisfies Record<string, ViewStyle>);
}
