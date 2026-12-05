import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { READER_BLOCK_PADDING } from "./mail-reader-layout";

export function EventReminderMessageBodyLoading() {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const skeleton = theme.colors.muted;

  return (
    <View
      style={styles.container}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading event reminder"
    >
      <View style={[styles.block, { width: 36, height: 36, borderRadius: 8, backgroundColor: skeleton }]} />
      <View style={[styles.block, { width: "62%", height: 28, borderRadius: 8, backgroundColor: skeleton }]} />
      <View style={[styles.block, { width: "38%", height: 16, marginTop: 8, borderRadius: 6, backgroundColor: skeleton }]} />

      <View style={styles.detailGroup}>
        {Array.from({ length: 3 }).map((_, index) => (
          <View key={index} style={styles.detailBlock}>
            <View style={[styles.block, { width: 48, height: 12, borderRadius: 4, backgroundColor: skeleton }]} />
            <View
              style={[
                styles.block,
                {
                  width: "100%",
                  height: 20,
                  marginTop: 8,
                  borderRadius: 6,
                  backgroundColor: skeleton,
                },
              ]}
            />
          </View>
        ))}
      </View>

      <View style={[styles.block, { width: 132, height: 44, marginTop: 12, borderRadius: 12, backgroundColor: skeleton }]} />

      <View style={styles.loadingRow}>
        <ActivityIndicator size="small" color={theme.colors.mutedForeground} />
        <Text style={styles.loadingText}>Loading reminder details…</Text>
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    container: {
      padding: READER_BLOCK_PADDING,
    },
    block: {
      marginBottom: 0,
    },
    detailGroup: {
      marginTop: 28,
      gap: 20,
    },
    detailBlock: {
      gap: 0,
    },
    loadingRow: {
      marginTop: 28,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["2"],
    },
    loadingText: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, ViewStyle | TextStyle>);
}
