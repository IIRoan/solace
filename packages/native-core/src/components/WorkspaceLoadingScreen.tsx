/** Gate shown while the encrypted workspace is prepared after sign-in; owns its mount lifecycle so it can fade into the app. */
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import { SheetButton } from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useAnnounce } from "@workspace/native-core/hooks/use-announce";
import { useReduceMotion } from "@workspace/native-core/lib/use-reduce-motion";
import {
  afterPaint,
  LOADING_SPLIT_INK_DURATION_MS,
  LOADING_SPLIT_INK_OPACITY,
} from "@workspace/calendar-core";
import { usePaintedValue } from "@workspace/native-core/hooks/use-painted-value";

const logoSource = require("../assets/logo.png");

const FADE_OUT_MS = 460;

interface WorkspaceLoadingScreenProps {
  /** When true the gate is shown; when it flips to false the screen fades out. */
  active: boolean;
  message: string;
  /** Given once startup has failed or drags on: starting it again now, or leaving the account. */
  recovery?: {
    canRetry: boolean;
    retrying: boolean;
    signingOut: boolean;
    onRetry: () => void;
    onSignOut: () => void;
  } | null;
}

const WEEKDAY_FORMAT = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const MONTH_FORMAT = new Intl.DateTimeFormat(undefined, { month: "long" });

function getDateParts(now: Date) {
  return {
    weekday: WEEKDAY_FORMAT.format(now).toUpperCase(),
    day: now.getDate().toString().padStart(2, "0"),
    month: MONTH_FORMAT.format(now),
    year: now.getFullYear().toString(),
  };
}

export function WorkspaceLoadingScreen({
  active,
  message,
  recovery = null,
}: WorkspaceLoadingScreenProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const reduceMotion = useReduceMotion();
  useAnnounce(active ? message : null);

  const [now, setNow] = useState(() => new Date());
  const [mounted, setMounted] = useState(false);
  if (active && !mounted) {
    setMounted(true);
    setNow(new Date());
  }
  const logoPulse = useSharedValue(0);
  const sweep = useSharedValue(0);
  const messageOpacity = useSharedValue(1);

  const { weekday, day, month, year } = useMemo(() => getDateParts(now), [now]);

  // Keep the date current without churning every render.
  useEffect(() => {
    if (!mounted) return;
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, [mounted]);

  // Covering is immediate; once `active` clears, the layer fades only after the app underneath has drawn.
  const revealing = usePaintedValue(!active) && !active;
  const screenOpacity = useDerivedValue(
    () =>
      revealing
        ? withTiming(
            0,
            { duration: FADE_OUT_MS, easing: Easing.out(Easing.cubic) },
            (finished) => {
              if (finished) scheduleOnRN(setMounted, false);
            },
          )
        : 1,
  );

  useEffect(() => {
    if (!mounted || reduceMotion) {
      logoPulse.value = 0;
      return;
    }
    const pulse = { duration: 1400, easing: Easing.inOut(Easing.sin) };
    logoPulse.value = withRepeat(
      withSequence(withTiming(1, pulse), withTiming(0, pulse)),
      -1,
    );
    return () => cancelAnimation(logoPulse);
  }, [logoPulse, mounted, reduceMotion]);

  useEffect(() => {
    sweep.value = reduceMotion ? 0.5 : 0;
    if (!mounted || reduceMotion) return;
    sweep.value = withRepeat(
      withTiming(1, {
        duration: LOADING_SPLIT_INK_DURATION_MS,
        easing: Easing.inOut(Easing.quad),
      }),
      -1,
      false,
    );
    return () => cancelAnimation(sweep);
  }, [sweep, mounted, reduceMotion]);

  useEffect(() => {
    if (reduceMotion) {
      messageOpacity.value = 1;
      return;
    }
    messageOpacity.value = 0.35;
    return afterPaint(() => {
      messageOpacity.value = withTiming(1, {
        duration: 320,
        easing: Easing.out(Easing.quad),
      });
    });
  }, [message, messageOpacity, reduceMotion]);

  const giantSize = Math.round(Math.min(Math.max(width * 0.54, 156), 256));
  const monthSize = Math.round(Math.min(Math.max(width * 0.095, 28), 44));
  const dayBoxWidth = Math.round(giantSize * 1.35);
  const bandWidth = Math.round(dayBoxWidth * 0.32);
  const trackWidth = Math.max(120, width - theme.spacing["6"] * 2);
  const barWidth = Math.round(trackWidth * 0.24);

  const screenStyle = useAnimatedStyle(() => ({ opacity: screenOpacity.value }));
  const logoStyle = useAnimatedStyle(() => ({
    opacity: interpolate(logoPulse.value, [0, 1], [1, 0.72]),
    transform: [{ scale: interpolate(logoPulse.value, [0, 1], [1, 1.04]) }],
  }));
  const sweepStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(sweep.value, [0, 1], [-barWidth, trackWidth]) },
    ],
  }));
  const bandX = useDerivedValue(() =>
    interpolate(sweep.value, [0, 1], [-bandWidth, dayBoxWidth]),
  );
  const inkClipStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: bandX.value }],
  }));
  const inkInnerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -bandX.value }],
  }));
  const messageStyle = useAnimatedStyle(() => ({ opacity: messageOpacity.value }));

  if (!mounted) return null;

  return (
    <Animated.View
      testID="workspace-loading-screen"
      accessibilityViewIsModal
      style={[
        StyleSheet.absoluteFill,
        styles.screen,
        screenStyle,
      ]}
    >
      <View
        style={[
          styles.content,
          {
            paddingTop: insets.top + theme.spacing["6"],
            paddingBottom: insets.bottom + theme.spacing["8"],
          },
        ]}
      >
        <View style={styles.topRow}>
          <View style={styles.brand}>
            <Animated.Image
              source={logoSource}
              style={[styles.logo, logoStyle]}
            />
            <Text style={styles.wordmark}>SOLACE</Text>
          </View>
          <Text style={styles.weekday}>{weekday}</Text>
        </View>

        <View style={styles.center}>
          <View style={{ width: dayBoxWidth, height: giantSize, overflow: "hidden" }}>
            <Text
              allowFontScaling={false}
              style={[styles.giantDay, { fontSize: giantSize, lineHeight: giantSize }]}
            >
              {day}
            </Text>
            <Animated.View
              testID="split-ink-highlight"
              pointerEvents="none"
              style={[
                styles.inkClip,
                { width: bandWidth, height: giantSize },
                inkClipStyle,
              ]}
            >
              <Animated.View style={[{ width: dayBoxWidth, height: giantSize }, inkInnerStyle]}>
                <Text
                  allowFontScaling={false}
                  style={[styles.giantDayHi, { fontSize: giantSize, lineHeight: giantSize }]}
                >
                  {day}
                </Text>
              </Animated.View>
            </Animated.View>
          </View>
          <View style={styles.centerOverlay} pointerEvents="none">
            <Text
              allowFontScaling={false}
              style={[styles.month, { fontSize: monthSize }]}
            >
              {month}
            </Text>
            <Text style={styles.year}>{year}</Text>
          </View>
        </View>

        <View style={styles.footer}>
          <Animated.Text
            accessibilityLiveRegion="polite"
            style={[styles.status, messageStyle]}
          >
            {message.replace(/…$/, "")}
          </Animated.Text>
          <View style={styles.track}>
            <Animated.View
              style={[
                styles.sweep,
                {
                  width: barWidth,
                  backgroundColor: theme.colors.primaryBase,
                  opacity: LOADING_SPLIT_INK_OPACITY.bar,
                },
                sweepStyle,
              ]}
            />
          </View>
          {recovery ? (
            <View style={styles.recovery}>
              {recovery.canRetry ? (
                <SheetButton
                  label="Try now"
                  variant="secondary"
                  onPress={recovery.onRetry}
                  pending={recovery.retrying && !recovery.signingOut}
                  disabled={recovery.signingOut}
                />
              ) : null}
              <SheetButton
                label="Sign out"
                variant="destructive"
                onPress={recovery.onSignOut}
                pending={recovery.signingOut}
              />
            </View>
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    screen: {
      backgroundColor: theme.colors.background,
      pointerEvents: "auto",
    },
    content: {
      flex: 1,
      justifyContent: "space-between",
      paddingHorizontal: theme.spacing["6"],
    },
    topRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.spacing["4"],
    },
    brand: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
    },
    logo: {
      width: 22,
      height: 22,
      borderRadius: 6,
    },
    wordmark: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "700",
      letterSpacing: 3,
    },
    weekday: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "600",
      letterSpacing: 2,
      flexShrink: 1,
      textAlign: "right",
    },
    center: {
      alignItems: "center",
      justifyContent: "center",
    },
    giantDay: {
      color: theme.colors.foreground,
      fontWeight: "700",
      textAlign: "center",
      fontVariant: ["tabular-nums"],
      opacity: LOADING_SPLIT_INK_OPACITY.base,
    },
    inkClip: {
      position: "absolute",
      top: 0,
      left: 0,
      overflow: "hidden",
    },
    giantDayHi: {
      color: theme.colors.foreground,
      fontWeight: "700",
      textAlign: "center",
      fontVariant: ["tabular-nums"],
      opacity: LOADING_SPLIT_INK_OPACITY.highlight,
    },
    centerOverlay: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      gap: 4,
    },
    month: {
      color: theme.colors.foreground,
      fontWeight: "700",
      letterSpacing: -0.5,
    },
    year: {
      color: theme.colors.mutedForeground,
      fontSize: 15,
      fontWeight: "500",
      fontVariant: ["tabular-nums"],
    },
    footer: {
      gap: theme.spacing["3"],
    },
    recovery: {
      gap: theme.spacing["2"],
      marginTop: theme.spacing["3"],
    },
    status: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "500",
      letterSpacing: 1.5,
      textTransform: "uppercase",
    },
    track: {
      height: 1,
      overflow: "hidden",
      backgroundColor: theme.colors.border,
    },
    sweep: {
      position: "absolute",
      top: 0,
      bottom: 0,
      left: 0,
    },
  });
}
