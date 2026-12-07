import { useEffect, useState } from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { useReduceMotion } from "@workspace/native-core/lib/use-reduce-motion";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { READER_BLOCK_GAP } from "./mail-reader-layout";

/** Mail that opens sooner never flashes the loader. */
export const MAIL_BODY_LOADER_DELAY_MS = 200;
const TURN_MS = 900;
const RING_SIZE = 52;

/** Stands in for the open mail while it decrypts and draws; both steps share `openedAt`, so they read as one wait. */
export function MailBodyLoader({ openedAt, encrypted }: { openedAt: number; encrypted: boolean }) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
  const shown = useShownFrom(openedAt + MAIL_BODY_LOADER_DELAY_MS);
  const rotate = useTurn();
  const label = encrypted ? "Decrypting on this device" : "Opening mail";

  return (
    <View style={styles.body} accessibilityRole="progressbar" accessibilityLabel={label}>
      {shown ? (
        <>
          <View style={styles.ring}>
            <View style={[StyleSheet.absoluteFill, styles.track]} />
            <Animated.View style={[StyleSheet.absoluteFill, styles.arc, { transform: [{ rotate }] }]} />
            <Feather name={encrypted ? "lock" : "mail"} size={17} color={skin.textSecondary} />
          </View>
          <Text style={styles.caption}>{label}</Text>
        </>
      ) : null}
    </View>
  );
}

function useShownFrom(at: number) {
  const [shown, setShown] = useState(() => Date.now() >= at);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setShown(true), at - Date.now());
    return () => clearTimeout(timer);
  }, [at, shown]);
  return shown;
}

function useTurn() {
  const [turn] = useState(() => new Animated.Value(0));
  const reduceMotion = useReduceMotion();
  useEffect(() => {
    if (reduceMotion) {
      turn.setValue(0);
      return;
    }
    const animation = Animated.loop(
      Animated.timing(turn, { toValue: 1, duration: TURN_MS, easing: Easing.linear, useNativeDriver: true }),
    );
    animation.start();
    return () => animation.stop();
  }, [turn, reduceMotion]);
  return turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const ring = { borderWidth: 3, borderRadius: RING_SIZE / 2 };
  const view = {
    body: {
      minHeight: 200,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: theme.spacing["3"],
      paddingVertical: READER_BLOCK_GAP,
    },
    ring: {
      width: RING_SIZE,
      height: RING_SIZE,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    track: {
      ...ring,
      borderColor: theme.colors.foreground + "1c",
    },
    arc: {
      ...ring,
      borderColor: "transparent",
      borderTopColor: skin.accent,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    caption: {
      ...skin.meta,
      textAlign: "center" as const,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
