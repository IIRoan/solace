import React, {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, Text } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { afterPaint } from "@workspace/calendar-core";
import * as Haptics from "expo-haptics";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "./ThemeProvider";
import { LAYER_Z } from "@workspace/native-core/lib/app-layout";
import {
  getSessionDataScope,
  subscribeSessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  enqueueToast,
  shownToasts,
  toastAnnouncement,
  toastDuration,
  toastsForScope,
  type ToastMessage,
  type ToastOptions,
  type ToastVariant,
} from "@workspace/native-core/lib/toast-queue";

export type { ToastAction, ToastOptions, ToastVariant } from "@workspace/native-core/lib/toast-queue";

export interface ToastContextValue {
  toast: (
    message: string,
    variant?: ToastVariant,
    options?: ToastOptions,
  ) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const ToastBottomOffsetContext = createContext<
  ((key: string, offset: number) => void) | null
>(null);

const EXIT_DURATION = 220;
const LIFT_DURATION = 220;
/** Counted from where the swipe is recognized, so a short flick is enough. */
const SWIPE_DISMISS_THRESHOLD = 24;
const SWIPE_VELOCITY_THRESHOLD = 200;
const SETTLE_SPRING = { damping: 24, stiffness: 320, mass: 0.8 };

function getVariantConfig(
  variant: ToastVariant,
  theme: ThemeTokens,
): {
  icon: React.ComponentProps<typeof Feather>["name"];
  iconColor: string;
} {
  switch (variant) {
    case "success":
      return { icon: "check", iconColor: theme.colors.success };
    case "error":
      return { icon: "x-circle", iconColor: theme.colors.destructive };
    case "info":
    default:
      return { icon: "info", iconColor: theme.colors.mutedForeground };
  }
}

function ToastItem({
  item,
  onRemove,
}: {
  item: ToastMessage;
  onRemove: (id: number) => void;
}) {
  const { theme } = useTheme();
  const config = getVariantConfig(item.variant, theme);

  const translateY = useSharedValue(90);
  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.94);
  const gestureTranslateY = useSharedValue(0);
  const isDismissing = useRef(false);

  const triggerDismiss = useCallback(() => {
    if (isDismissing.current) return;
    isDismissing.current = true;
    opacity.value = withTiming(0, { duration: EXIT_DURATION });
    translateY.value = withTiming(
      80,
      { duration: EXIT_DURATION },
      (finished) => {
        if (finished) scheduleOnRN(onRemove, item.id);
      },
    );
    scale.value = withTiming(0.92, { duration: EXIT_DURATION });
  }, [item.id, onRemove, opacity, scale, translateY]);

  const { onDismiss } = item;
  const dismissByHand = useCallback(() => {
    if (isDismissing.current) return;
    onDismiss?.();
    triggerDismiss();
  }, [onDismiss, triggerDismiss]);

  const show = useEffectEvent(() => {
    translateY.value = withSpring(0, SETTLE_SPRING);
    opacity.value = withTiming(1, { duration: 200 });
    scale.value = withSpring(1, { damping: 20, stiffness: 300 });

    // Haptics are best-effort; a device without them still shows the toast.
    if (item.variant === "error") {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
    } else if (item.variant === "success") {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    }

    // Android announces the live region itself.
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibilityWithOptions(toastAnnouncement(item), { queue: true });

    return item.duration === null ? undefined : setTimeout(() => triggerDismiss(), item.duration);
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelShow = afterPaint(() => {
      timer = show();
    });
    return () => {
      cancelShow();
      clearTimeout(timer);
    };
  }, []);

  const panGesture = Gesture.Pan()
    .activeOffsetY(10)
    .onUpdate((e) => {
      if (e.translationY > 0) {
        gestureTranslateY.value = e.translationY;
        opacity.value = Math.max(0, 1 - e.translationY / 120);
      }
    })
    .onEnd((e) => {
      if (
        e.translationY > SWIPE_DISMISS_THRESHOLD ||
        e.velocityY > SWIPE_VELOCITY_THRESHOLD
      ) {
        scheduleOnRN(dismissByHand);
      } else {
        gestureTranslateY.value = withSpring(0, SETTLE_SPRING);
        opacity.value = withTiming(1, { duration: 150 });
      }
    });

  // Tap-to-dismiss would race the action button, so actionable toasts dismiss by swipe or timeout.
  const tapGesture = Gesture.Tap().enabled(!item.action).onEnd(() => {
    scheduleOnRN(dismissByHand);
  });

  const combinedGesture = Gesture.Race(panGesture, tapGesture);

  const handleActionPress = useCallback(() => {
    if (isDismissing.current) return;
    item.action?.onPress();
    triggerDismiss();
  }, [item.action, triggerDismiss]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      { translateY: translateY.value + gestureTranslateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={combinedGesture}>
      <Animated.View
        style={[
          styles.card,
          animatedStyle,
          {
            backgroundColor: theme.colors.popover,
            borderColor: theme.colors.border,
            borderRadius: theme.borderRadius.xl,
            ...Platform.select({
              ios: {
                // repo-rules-allow theme-tokens-only: RN shadowColor is a platform literal with no theme token.
                shadowColor: "#000",
                shadowOffset: { width: 0, height: 2 },
                shadowOpacity: 0.08,
                shadowRadius: 8,
              },
              android: { elevation: 4 },
            }),
          },
        ]}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={toastAnnouncement(item)}
      >
        <Feather
          name={config.icon}
          size={15}
          color={config.iconColor}
          style={styles.icon}
        />
        <Text
          style={[
            styles.message,
            {
              color: theme.colors.foreground,
              fontSize: theme.typography.fontSize.sm.size,
              lineHeight: theme.typography.fontSize.sm.lineHeight,
              fontWeight:
                theme.typography.fontWeight
                  .medium as import("react-native").TextStyle["fontWeight"],
            },
          ]}
        >
          {item.message}
        </Text>
        {item.action ? (
          <Pressable
            onPress={handleActionPress}
            accessibilityRole="button"
            accessibilityLabel={item.action.label}
            style={({ pressed }) => [
              styles.action,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={{
                color: theme.colors.primaryBase,
                fontSize: theme.typography.fontSize.sm.size,
                lineHeight: theme.typography.fontSize.sm.lineHeight,
                fontWeight:
                  theme.typography.fontWeight
                    .semibold as import("react-native").TextStyle["fontWeight"],
              }}
            >
              {item.action.label}
            </Text>
          </Pressable>
        ) : null}
        {item.duration === null ? (
          <Pressable
            onPress={dismissByHand}
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
            style={({ pressed }) => [
              styles.dismiss,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Feather name="x" size={16} color={theme.colors.mutedForeground} />
          </Pressable>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
}

function WaitingToasts({ count }: { count: number }) {
  const { theme } = useTheme();
  return (
    <Text
      accessibilityLabel={`${count} more, shown once you close these`}
      style={[
        styles.waiting,
        {
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderRadius: theme.borderRadius.xl,
          color: theme.colors.mutedForeground,
          fontSize: theme.typography.fontSize.xs.size,
          lineHeight: theme.typography.fontSize.xs.lineHeight,
        },
      ]}
    >
      {`${count} more`}
    </Text>
  );
}

let nextId = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const insets = useSafeAreaInsets();
  const bottomOffsets = useRef(new Map<string, number>());
  const liftY = useSharedValue(0);

  const setBottomOffset = useCallback(
    (key: string, offset: number) => {
      if (offset > 0) {
        bottomOffsets.current.set(key, offset);
      } else {
        bottomOffsets.current.delete(key);
      }
      liftY.value = withTiming(
        Math.max(0, ...bottomOffsets.current.values()),
        { duration: LIFT_DURATION },
      );
    },
    [liftY],
  );

  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -liftY.value }],
  }));

  const toast = useCallback(
    (
      message: string,
      variant: ToastVariant = "success",
      options?: ToastOptions,
    ) => {
      const next: ToastMessage = {
        id: nextId++,
        message,
        variant,
        duration: toastDuration(message, variant, options),
        action: options?.action,
        onDismiss: options?.onDismiss,
        scope: getSessionDataScope(),
      };
      setToasts((prev) => enqueueToast(prev, next));
    },
    [],
  );

  const remove = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(
    () => subscribeSessionDataScope(() => setToasts((prev) => toastsForScope(prev, getSessionDataScope()))),
    [],
  );

  const value = useMemo<ToastContextValue>(() => ({ toast }), [toast]);
  const { shown, waiting } = shownToasts(toasts);

  return (
    <ToastContext.Provider value={value}>
      <ToastBottomOffsetContext.Provider value={setBottomOffset}>
        {children}
      </ToastBottomOffsetContext.Provider>
      <Animated.View
        style={[styles.overlay, { bottom: insets.bottom + 16 }, liftStyle]}
        pointerEvents="box-none"
      >
        {waiting > 0 ? <WaitingToasts count={waiting} /> : null}
        {shown.map((item) => (
          <ToastItem key={item.id} item={item} onRemove={remove} />
        ))}
      </Animated.View>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = use(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}

/** Lifts toasts by `offset` while the caller is mounted, to clear a docked bar; 0 means no lift. */
export function useToastBottomOffset(offset: number): void {
  const key = useId();
  const setBottomOffset = use(ToastBottomOffsetContext);

  useEffect(() => {
    setBottomOffset?.(key, offset);
    return () => setBottomOffset?.(key, 0);
  }, [key, offset, setBottomOffset]);
}

const styles = StyleSheet.create({
  overlay: {
    position: "absolute",
    left: 16,
    right: 16,
    zIndex: LAYER_Z.toast,
    alignItems: "stretch",
    pointerEvents: "box-none",
    gap: 8,
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 10,
  },
  waiting: {
    alignSelf: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  icon: {
    flexShrink: 0,
  },
  message: {
    flex: 1,
  },
  action: {
    flexShrink: 0,
    minHeight: 44,
    minWidth: 44,
    // The 44pt target reaches into the card's own padding, so the toast keeps its height.
    marginVertical: -12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  dismiss: {
    flexShrink: 0,
    width: 44,
    height: 44,
    marginVertical: -12,
    marginRight: -12,
    alignItems: "center",
    justifyContent: "center",
  },
});
