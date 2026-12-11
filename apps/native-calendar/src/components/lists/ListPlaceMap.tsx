import React, { useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { afterPaint, listPlaceDistanceLabel, listPlaceMapCentre, type ListPlaceResult } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useNativeListPlaceMap } from "../../hooks/use-lists";

type Styles = ReturnType<typeof createStyles>;

// Further than the tray is tall, so it rises from below the page's edge.
const TRAY_HIDDEN = 480;

/** The place a tapped result names, in a tray risen over the bottom of the page: Apple's map (tapped, it offers the maps apps), what is known of it, and Use. */
export function ListPlaceMap({
  result,
  near,
  onUse,
  onOpen,
  onHeight,
}: {
  result: ListPlaceResult;
  near: string | null;
  onUse: () => void;
  onOpen: () => void;
  /** The tray's height, so the page can scroll its last results above it. */
  onHeight: (height: number) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const map = useNativeListPlaceMap(result);
  // The map on screen, kept under the next one until that has faded in, so switching places never flashes the empty frame.
  const [shown, setShown] = useState<string | null>(null);
  // Until the place now named has its own map, the last one stays dimmed, so a map never passes for the wrong place.
  const stale = shown !== null && shown !== map.image;
  const layers = map.failed ? [] : [shown, map.image].filter((source, index, all): source is string => source !== null && all.indexOf(source) === index);
  const distance = result.distanceKm === null ? null : listPlaceDistanceLabel(result.distanceKm);
  const facts = [result.category, distance && near ? `${distance} from ${near}` : distance].filter(Boolean).join(" · ");

  const rise = useSharedValue(TRAY_HIDDEN);
  useEffect(
    () =>
      afterPaint(() => {
        rise.value = withTiming(0, { duration: 300, easing: Easing.out(Easing.cubic) });
      }),
    [rise],
  );
  const riseStyle = useAnimatedStyle(() => ({ transform: [{ translateY: rise.value }] }));
  const bottom = useMemo(() => ({ paddingBottom: insets.bottom + theme.spacing["4"] }), [insets.bottom, theme.spacing]);

  return (
    <Animated.View style={[styles.tray, bottom, riseStyle]} onLayout={(event) => onHeight(event.nativeEvent.layout.height)}>
      <Pressable style={styles.map} onPress={onOpen} accessibilityRole="button" accessibilityLabel={`Directions to ${result.name}`}>
        {layers.map((source) => (
          <View key={source} style={[StyleSheet.absoluteFill, stale && source === shown && styles.stale]}>
            <MapLayer source={source} fresh={source !== shown} onShown={setShown} />
          </View>
        ))}
        {shown && !stale && !map.failed ? null : <MapWaiting failed={map.failed} styles={styles} color={theme.colors.mutedForeground} />}
      </Pressable>
      <PlaceLabel key={`${listPlaceMapCentre(result)}\n${result.name}`} name={result.name} address={result.address ?? null} facts={facts} styles={styles} />
      <Pressable
        style={({ pressed }) => [styles.use, pressed && styles.usePressed]}
        onPress={onUse}
        accessibilityRole="button"
        accessibilityLabel={`Use ${result.name}`}
      >
        <Feather name="check" size={17} color={theme.colors.primaryForeground} />
        <Text style={styles.useLabel}>Use this place</Text>
      </Pressable>
    </Animated.View>
  );
}

/** A found place's number in its row, or the accent pin on the one the tray shows. */
export function ListPlaceMark({ index, shown }: { index: number; shown: boolean }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.mark}>
      {shown ? <Feather name="map-pin" size={18} color={theme.colors.primaryBase} /> : <Text style={styles.markNumber}>{index + 1}</Text>}
    </View>
  );
}

/** One map, faded in over the last once it has loaded and painted. */
function MapLayer({ source, fresh, onShown }: { source: string; fresh: boolean; onShown: (source: string) => void }) {
  const reduceMotion = useReducedMotion();
  const opacity = useSharedValue(fresh ? 0 : 1);
  const scale = useSharedValue(fresh && !reduceMotion ? 1.03 : 1);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!loaded || !fresh) return;
    const cancelWait = afterPaint(() => {
      scale.value = withTiming(1, { duration: 340, easing: Easing.out(Easing.cubic) });
      opacity.value = withTiming(1, { duration: 280, easing: Easing.out(Easing.quad) }, (finished) => {
        if (finished) scheduleOnRN(onShown, source);
      });
    });
    return () => {
      cancelWait();
      cancelAnimation(opacity);
      cancelAnimation(scale);
    };
  }, [fresh, loaded, onShown, opacity, scale, source]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      <Image source={{ uri: source }} style={StyleSheet.absoluteFill} resizeMode="cover" onLoad={() => setLoaded(true)} accessibilityIgnoresInvertColors />
    </Animated.View>
  );
}

/** What the map shows while it loads: a pin breathing, or a short note when there is none. */
function MapWaiting({ failed, styles, color }: { failed: boolean; styles: Styles; color: string }) {
  const opacity = useSharedValue(0.6);

  useEffect(() => {
    if (failed) return;
    opacity.value = withRepeat(withTiming(0.25, { duration: 900, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(opacity);
  }, [failed, opacity]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <View pointerEvents="none" style={styles.waiting}>
      <Animated.View style={style}>
        <Feather name="map-pin" size={22} color={color} />
      </Animated.View>
      {failed ? <Text style={styles.waitingNote}>No map for this place right now</Text> : null}
    </View>
  );
}

/** The place's name and what is known of it, faded in for each place the tray shows. */
function PlaceLabel({ name, address, facts, styles }: { name: string; address: string | null; facts: string; styles: Styles }) {
  const fade = useFadeInAfterPaint(200);
  return (
    <Animated.View style={fade}>
      <Text style={styles.labelName} numberOfLines={1}>
        {name}
      </Text>
      {address ? (
        <Text style={styles.labelDetail} numberOfLines={1}>
          {address}
        </Text>
      ) : null}
      {facts ? (
        <Text style={styles.labelDetail} numberOfLines={1}>
          {facts}
        </Text>
      ) : null}
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    tray: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      gap: theme.spacing["3"],
      paddingTop: theme.spacing["3"],
      paddingHorizontal: theme.spacing["4"],
      borderTopLeftRadius: theme.borderRadius.sheet,
      borderTopRightRadius: theme.borderRadius.sheet,
      backgroundColor: theme.colors.popover,
      ...(theme.shadows.lg ? { boxShadow: [theme.shadows.lg] } : null),
    },
    map: {
      height: 150,
      overflow: "hidden",
      borderRadius: theme.borderRadius["2xl"],
      backgroundColor: theme.colors.muted,
    },
    stale: {
      opacity: 0.4,
    },
    waiting: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["2"],
    },
    waitingNote: {
      fontSize: 13,
      color: theme.colors.mutedForeground,
    },
    labelName: {
      fontSize: 16,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    labelDetail: {
      marginTop: 2,
      fontSize: 13,
      color: theme.colors.mutedForeground,
    },
    use: {
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["2"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.primaryBase,
    },
    usePressed: {
      opacity: 0.85,
    },
    useLabel: {
      fontSize: 16,
      fontWeight: "600",
      color: theme.colors.primaryForeground,
    },
    mark: {
      width: 20,
      alignItems: "center",
    },
    markNumber: {
      fontSize: 13,
      fontWeight: "600",
      color: theme.colors.mutedForeground,
    },
  });
}
