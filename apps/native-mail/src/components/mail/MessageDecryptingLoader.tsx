import { useEffect, useState } from "react";
import { Animated, StyleSheet, View, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useReduceMotion } from "@workspace/native-core/lib/use-reduce-motion";
import { READER_BLOCK_PADDING } from "./mail-reader-layout";

const BODY_LINE_WIDTHS = [1, 0.94, 0.82, 0.9, 0.68, 0.76, 0.58] as const;
const PULSE_REST_OPACITY = 0.7;

function useSkeletonPulse() {
  const [opacity] = useState(() => new Animated.Value(0.45));
  const reduceMotion = useReduceMotion();

  useEffect(() => {
    if (reduceMotion) {
      opacity.setValue(PULSE_REST_OPACITY);
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.45,
          duration: 700,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity, reduceMotion]);

  return opacity;
}

export function MessageDecryptingSkeleton() {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const pulse = useSkeletonPulse();
  const barColor = theme.colors.muted;

  return (
    <View
      style={styles.body}
      accessibilityRole="progressbar"
      accessibilityLabel="Decrypting message"
    >
      <View style={styles.lines}>
        {BODY_LINE_WIDTHS.map((widthRatio) => (
          <Animated.View
            key={widthRatio}
            style={[
              styles.line,
              {
                width: `${widthRatio * 100}%`,
                backgroundColor: barColor,
                opacity: pulse,
              },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    body: {
      minHeight: 160,
      padding: READER_BLOCK_PADDING,
    },
    lines: {
      gap: theme.spacing["2.5"],
      width: "100%",
    },
    line: {
      height: 10,
      borderRadius: theme.borderRadius.sm,
    },
  } satisfies Record<string, ViewStyle>);
}
