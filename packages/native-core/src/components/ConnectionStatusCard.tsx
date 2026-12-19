import { useMemo, useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated from "react-native-reanimated";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  apiReachabilityProbe,
  useConnectionStatus,
  type ReachabilityProbes,
} from "@workspace/calendar-client/use-connection-status";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { httpClient } from "@workspace/native-core/lib/api";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

/** Checks for an app that talks only to the API; Mail adds its own JMAP check. */
export const API_REACHABILITY_PROBES: ReachabilityProbes = {
  api: apiReachabilityProbe(httpClient),
};

/** The one persistent notice: above the bottom bar while a Solace server cannot be reached, and briefly once it answers again. */
export function ConnectionStatusCard({
  probes,
  bottom,
}: {
  probes: ReachabilityProbes;
  bottom: number;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const status = useConnectionStatus(probes);
  const [expanded, setExpanded] = useState(false);
  const fade = useFadeInAfterPaint(220, status !== null);
  const label = status?.label;
  useEffect(() => {
    if (label) AccessibilityInfo.announceForAccessibility(label);
  }, [label]);
  if (!status) return null;
  const down = status.kind === "down";
  return (
    <Animated.View style={[styles.card, { bottom }, fade]}>
      <View style={styles.row}>
        <Feather
          name={down ? "cloud-off" : "check"}
          size={18}
          color={theme.colors.background}
        />
        <Pressable
          disabled={!down}
          onPress={() => setExpanded(!expanded)}
          style={styles.text}
          accessibilityRole={down ? "button" : "text"}
          accessibilityState={down ? { expanded } : undefined}
          accessibilityHint={down ? "Shows what is affected" : undefined}
        >
          <Text style={styles.title}>{status.label}</Text>
          <Text style={styles.detail}>
            {down ? status.retryText : status.description}
          </Text>
        </Pressable>
        {down ? (
          <Pressable
            onPress={status.retryNow}
            disabled={status.checking}
            hitSlop={4}
            style={({ pressed }) => [
              styles.retry,
              (pressed || status.checking) && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityState={{ disabled: status.checking }}
          >
            <Text style={styles.retryText}>Try now</Text>
          </Pressable>
        ) : null}
      </View>
      {down && expanded ? (
        <Text style={[styles.detail, styles.description]}>
          {status.description}
        </Text>
      ) : null}
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    card: {
      position: "absolute",
      left: theme.spacing["4"],
      right: theme.spacing["4"],
      zIndex: 30,
      paddingVertical: theme.spacing["3"],
      paddingLeft: theme.spacing["4"],
      paddingRight: theme.spacing["3"],
      borderRadius: theme.borderRadius["2xl"],
      backgroundColor: theme.colors.foreground,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["3"],
    },
    text: { flex: 1, minWidth: 0 },
    title: {
      fontSize: 15,
      lineHeight: 20,
      fontWeight: "600",
      color: theme.colors.background,
    },
    detail: {
      fontSize: 13,
      lineHeight: 18,
      fontVariant: ["tabular-nums"],
      color: theme.colors.background + "BF",
    },
    description: {
      marginTop: theme.spacing["2"],
      paddingLeft: 18 + theme.spacing["3"],
    },
    retry: {
      minHeight: 40,
      justifyContent: "center",
      paddingHorizontal: theme.spacing["3"],
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.background + "26",
    },
    retryText: {
      fontSize: 14,
      fontWeight: "600",
      color: theme.colors.background,
    },
    pressed: { opacity: 0.6 },
  });
}
