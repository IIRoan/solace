/** Gate shown while the encrypted workspace is prepared after sign-in; owns its mount lifecycle so it can fade into the app. */
import { useEffect, useId, useMemo, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedProps,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, {
  ClipPath,
  Defs,
  G,
  Image as SvgImage,
  LinearGradient,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "../providers/ThemeProvider";
import { useReduceMotion } from "../lib/use-reduce-motion";
import {
  afterPaint,
  STARLIGHT_CURTAIN_DURATION_MS,
  STARLIGHT_SKY_DRIFT_DURATION_MS,
  STARLIGHT_SKY_PAN,
  STARLIGHT_WINDOW_OPACITY,
} from "@workspace/calendar-core";
import { usePaintedValue } from "../hooks/use-painted-value";

const logoSource = require("../assets/logo.png");
const starlightSource = require("../assets/loading-starlight.jpg");

const AnimatedRect = Animated.createAnimatedComponent(Rect);
const AnimatedSvgImage = Animated.createAnimatedComponent(SvgImage);

const FADE_OUT_MS = 460;
const SWEEP_DURATION_MS = 2800;

interface WorkspaceLoadingScreenProps {
  /** When true the gate is shown; when it flips to false the screen fades out. */
  active: boolean;
  message: string;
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
}: WorkspaceLoadingScreenProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const reduceMotion = useReduceMotion();
  const baseId = useId();
  const clipId = `${baseId}-day-clip`;
  const curtainGradId = `${baseId}-curtain`;

  const [mounted, setMounted] = useState(false);
  if (active && !mounted) {
    setMounted(true);
  }
  const logoPulse = useSharedValue(0);
  const sweep = useSharedValue(0);
  const curtain = useSharedValue(0);
  const skyDrift = useSharedValue(0);
  const messageOpacity = useSharedValue(0.7);

  const [now, setNow] = useState(() => new Date());
  const { weekday, day, month, year } = useMemo(() => getDateParts(now), [now]);

  // Keep the date current without churning every render.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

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
      withTiming(1, { duration: SWEEP_DURATION_MS, easing: Easing.inOut(Easing.sin) }),
      -1,
      false,
    );
    return () => cancelAnimation(sweep);
  }, [sweep, mounted, reduceMotion]);

  useEffect(() => {
    curtain.value = reduceMotion ? 0.5 : 0;
    if (!mounted || reduceMotion) return;
    curtain.value = withRepeat(
      withTiming(1, { duration: STARLIGHT_CURTAIN_DURATION_MS, easing: Easing.linear }),
      -1,
      true,
    );
    return () => cancelAnimation(curtain);
  }, [curtain, mounted, reduceMotion]);

  useEffect(() => {
    skyDrift.value = 0.5;
    if (!mounted || reduceMotion) return;
    const drift = { duration: STARLIGHT_SKY_DRIFT_DURATION_MS, easing: Easing.linear };
    skyDrift.value = 0;
    skyDrift.value = withRepeat(
      withSequence(withTiming(1, drift), withTiming(0, drift)),
      -1,
    );
    return () => cancelAnimation(skyDrift);
  }, [skyDrift, mounted, reduceMotion]);

  useEffect(() => {
    if (reduceMotion) {
      messageOpacity.value = 0.7;
      return;
    }
    messageOpacity.value = 0.35;
    return afterPaint(() => {
      messageOpacity.value = withTiming(0.7, {
        duration: 320,
        easing: Easing.out(Easing.quad),
      });
    });
  }, [message, messageOpacity, reduceMotion]);

  const giantSize = Math.min(Math.max(width * 0.58, 160), 280);
  const monthSize = Math.min(Math.max(width * 0.1, 28), 46);
  const svgWidth = Math.max(
    180,
    Math.min(width - theme.spacing["6"] * 2, Math.round(giantSize * 1.65)),
  );
  const svgHeight = Math.round(giantSize * 1.05);
  const textY = Math.round(svgHeight * 0.5 + giantSize * 0.35);
  const curtainWidth = svgWidth * 3;
  const letterSpacing = -giantSize * 0.055;

  const sweepTravel = width * 0.62;
  const screenStyle = useAnimatedStyle(() => ({ opacity: screenOpacity.value }));
  const logoStyle = useAnimatedStyle(() => ({
    opacity: interpolate(logoPulse.value, [0, 1], [1, 0.72]),
    transform: [{ scale: interpolate(logoPulse.value, [0, 1], [1, 1.04]) }],
  }));
  const sweepStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(sweep.value, [0, 1], [-sweepTravel, sweepTravel]) },
    ],
  }));
  const messageStyle = useAnimatedStyle(() => ({ opacity: messageOpacity.value }));
  const curtainProps = useAnimatedProps(() => ({
    x: interpolate(curtain.value, [0, 1], [-svgWidth * 1.5, -svgWidth * 0.5]),
  }));
  const skyProps = useAnimatedProps(() => ({
    x: interpolate(skyDrift.value, [0, 1], [svgWidth * STARLIGHT_SKY_PAN.startX, svgWidth * STARLIGHT_SKY_PAN.endX]),
    y: -18,
  }));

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
          <Svg
            testID="starlight-window-svg"
            width={svgWidth}
            height={svgHeight}
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          >
            <Defs>
              <ClipPath id={clipId}>
                <SvgText
                  x={svgWidth / 2}
                  y={textY}
                  textAnchor="middle"
                  fontSize={giantSize}
                  fontWeight="800"
                  letterSpacing={letterSpacing}
                >
                  {day}
                </SvgText>
              </ClipPath>
              <LinearGradient id={curtainGradId} x1="0%" y1="0%" x2="100%" y2="12%">
                <Stop offset="0%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainOuter} />
                <Stop offset="33%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainOuter} />
                <Stop offset="44%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainShoulder} />
                <Stop offset="50%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainPeak} />
                <Stop offset="56%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainShoulder} />
                <Stop offset="67%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainOuter} />
                <Stop offset="100%" stopColor={theme.colors.background} stopOpacity={STARLIGHT_WINDOW_OPACITY.curtainOuter} />
              </LinearGradient>
            </Defs>

            {/* Paint the outer perimeter stroke behind an opaque fill so variable-font contour overlaps inside glyphs stay hidden. */}
            <SvgText
              x={svgWidth / 2}
              y={textY}
              textAnchor="middle"
              fontSize={giantSize}
              fontWeight="800"
              letterSpacing={letterSpacing}
              fill="none"
              stroke={theme.colors.primaryBase}
              strokeWidth={2.2}
              strokeLinejoin="round"
              strokeOpacity={STARLIGHT_WINDOW_OPACITY.stroke}
            >
              {day}
            </SvgText>

            <SvgText
              x={svgWidth / 2}
              y={textY}
              textAnchor="middle"
              fontSize={giantSize}
              fontWeight="800"
              letterSpacing={letterSpacing}
              fill={theme.colors.background}
            >
              {day}
            </SvgText>

            <G clipPath={`url(#${clipId})`}>
              <Rect
                x={0}
                y={0}
                width={svgWidth}
                height={svgHeight}
                fill={theme.colors.foreground}
                fillOpacity={0.06}
              />
              <AnimatedSvgImage
                href={starlightSource}
                width={svgWidth * STARLIGHT_SKY_PAN.width}
                height={svgHeight + 36}
                preserveAspectRatio="xMidYMid slice"
                opacity={STARLIGHT_WINDOW_OPACITY.sky}
                animatedProps={skyProps}
              />
              <Rect
                x={0}
                y={0}
                width={svgWidth}
                height={svgHeight}
                fill={theme.colors.background}
                fillOpacity={STARLIGHT_WINDOW_OPACITY.veil}
              />
            </G>

            <AnimatedRect
              y={0}
              width={curtainWidth}
              height={svgHeight}
              fill={`url(#${curtainGradId})`}
              animatedProps={curtainProps}
            />
          </Svg>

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
            style={[styles.status, messageStyle]}
          >
            {message.replace(/…$/, "")}
          </Animated.Text>
          <View style={styles.track}>
            <Animated.View
              style={[
                styles.sweep,
                {
                  backgroundColor: theme.colors.primaryBase,
                  opacity: STARLIGHT_WINDOW_OPACITY.progressSweep,
                },
                sweepStyle,
              ]}
            />
          </View>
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
      borderRadius: 11,
    },
    wordmark: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "700",
      letterSpacing: 3,
      opacity: 0.6,
    },
    weekday: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "600",
      letterSpacing: 2,
      opacity: 0.6,
      flexShrink: 1,
      textAlign: "right",
    },
    center: {
      alignItems: "center",
      justifyContent: "center",
    },
    centerOverlay: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
    },
    month: {
      color: theme.colors.foreground,
      fontWeight: "800",
      letterSpacing: -0.5,
    },
    year: {
      color: theme.colors.mutedForeground,
      fontSize: 15,
      fontWeight: "500",
      opacity: 0.75,
    },
    footer: {
      gap: theme.spacing["3"],
    },
    status: {
      color: theme.colors.mutedForeground,
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: "500",
      letterSpacing: 1.5,
      textTransform: "uppercase",
    },
    track: {
      height: 2,
      borderRadius: 999,
      overflow: "hidden",
      backgroundColor: theme.colors.border,
    },
    sweep: {
      position: "absolute",
      top: 0,
      bottom: 0,
      width: "38%",
      borderRadius: 999,
    },
  });
}
