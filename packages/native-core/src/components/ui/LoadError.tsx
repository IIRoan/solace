import { useMemo } from "react";
import { StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { SheetButton } from "@workspace/native-core/components/sheet/SheetSections";
import { useAnnounce } from "@workspace/native-core/hooks/use-announce";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

const ADVICE = "Check your connection and try again.";

/** Stands where content that failed to load would be, so a failure never reads as an empty list. */
export function LoadError({
  title,
  onRetry,
  retrying = false,
}: {
  title: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  useAnnounce(`${title}. ${ADVICE}`);
  return (
    <View style={styles.container}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite">
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.body}>{ADVICE}</Text>
      </View>
      <View style={styles.action}>
        <SheetButton label="Try again" variant="secondary" onPress={onRetry} pending={retrying} />
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const { fontSize, fontWeight } = theme.typography;
  return StyleSheet.create({
    container: {
      flexGrow: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["4"],
      padding: theme.spacing["8"],
    } satisfies ViewStyle,
    title: {
      fontSize: fontSize.lg.size,
      lineHeight: fontSize.lg.lineHeight,
      fontWeight: fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.foreground,
      textAlign: "center",
    } satisfies TextStyle,
    body: {
      marginTop: theme.spacing["1"],
      fontSize: fontSize.sm.size,
      lineHeight: fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
      textAlign: "center",
    } satisfies TextStyle,
    action: { alignSelf: "stretch", maxWidth: 240, width: "100%", marginHorizontal: "auto" } satisfies ViewStyle,
  });
}
