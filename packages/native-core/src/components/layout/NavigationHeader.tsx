import React, { useMemo } from "react";
import {
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useRouter } from "expo-router";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  LAYOUT_ICON,
  LAYOUT_METRICS,
  layoutHeaderShell,
  layoutTitleStyle,
} from "@workspace/native-core/lib/app-layout";
import { HeaderIconButton } from "./HeaderIconButton";

interface NavigationHeaderProps {
  title: string;
  onBack?: () => void;
  trailing?: React.ReactNode;
}

export function NavigationHeader({ title, onBack, trailing }: NavigationHeaderProps) {
  const { theme } = useTheme();
  const router = useRouter();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <View style={styles.shell}>
      <HeaderIconButton
        name="arrow-left"
        size={LAYOUT_ICON.back}
        onPress={onBack ?? (() => router.back())}
        accessibilityLabel="Go back"
      />
      <View style={styles.titleBlock}>
        <View style={styles.titleRow}>
          <Text
            style={[styles.title, layoutTitleStyle(theme, "lg")]}
            numberOfLines={2}
            accessibilityRole="header"
          >
            {title}
          </Text>
        </View>
      </View>

      {trailing ? (
        <View style={styles.sideSlot}>{trailing}</View>
      ) : (
        <View style={styles.sidePlaceholder} />
      )}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    shell: {
      ...layoutHeaderShell(theme),
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["1"],
    } as ViewStyle,
    sideSlot: {
      alignItems: "flex-end",
      justifyContent: "center",
      flexShrink: 0,
      maxWidth: "42%",
    } as ViewStyle,
    sidePlaceholder: {
      width: LAYOUT_METRICS.sideSlot,
    } as ViewStyle,
    titleBlock: {
      flex: 1,
      minWidth: 0,
      gap: 2,
      alignItems: "center",
    } as ViewStyle,
    titleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["1"],
      minWidth: 0,
      alignSelf: "stretch",
    } as ViewStyle,
    title: {
      flex: 1,
      minWidth: 0,
      textAlign: "center",
    } as TextStyle,
  });
}
