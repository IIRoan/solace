import {
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextStyle,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ComponentType,
  type EffectCallback,
  type ReactNode,
  type Ref,
} from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ScrollView } from "react-native-gesture-handler";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  type WithSpringConfig,
  type WithTimingConfig,
} from "react-native-reanimated";
import GorhomBottomSheet, {
  BottomSheetScrollView as GorhomBottomSheetScrollView,
  BottomSheetTextInput as GorhomBottomSheetTextInput,
  useBottomSheetInternal,
  type BottomSheetBackdropProps,
  type BottomSheetBackgroundProps,
  type BottomSheetScrollViewMethods,
} from "@gorhom/bottom-sheet";
import { Feather } from "@expo/vector-icons";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import type { ThemeTokens } from "@workspace/design-tokens";
import { LAYER_Z, LAYOUT_ICON, layoutSideSlot } from "@workspace/native-core/lib/app-layout";
import { useReduceMotion } from "@workspace/native-core/lib/use-reduce-motion";
import { splitSheetChildren } from "./sheet/sheet-children";
import { SheetViewport } from "./sheet/SheetViewport";

const SHEET_TOP_GAP = 16;
const HANDLE_PILL_WIDTH = 38;
const HANDLE_PILL_HEIGHT = 5;
const FOOTER_BASE_PADDING = 16;
const OVERLAY_LIGHT = 0.5;
const OVERLAY_DARK = 0.75;
/** Scrim at the lowest of several snaps, as a share of the full scrim reached at the tallest. */
const PARTIAL_SNAP_SCRIM = 0.35;
/** Unmounts a closing sheet whose slide-out Gorhom never reports (e.g. closed before its first layout). */
const SHEET_CLOSE_FALLBACK_MS = 1200;
/** Horizontal slop before the sheet pan gives way to horizontal gestures (page back-swipe, carousels). */
const PAN_FAIL_OFFSET_X: [number, number] = [-12, 12];
const PAN_ACTIVE_OFFSET_Y: [number, number] = [-6, 6];

type SheetTextInputProps = TextInputProps & { ref?: Ref<TextInputInstance> };
// Gorhom still types its input ref as the TextInput component from before RN 0.88.
const GorhomTextInput =
  GorhomBottomSheetTextInput as ComponentType<SheetTextInputProps>;

const SHEET_SPRING: WithSpringConfig = {
  stiffness: 200,
  damping: 24,
  mass: 1,
  overshootClamping: false,
};
const SHEET_REDUCED: WithTimingConfig = {
  duration: 220,
  easing: Easing.out(Easing.cubic),
};

export interface BottomSheetProps {
  visible: boolean;
  onDismiss: () => void;
  onCloseComplete?: () => void;
  /** Changing this while visible replaces the sheet with a fresh one (e.g. a tap during a swipe-close). */
  presentKey?: number;
  children: ReactNode;
  /** Snap points as fractions of screen height (default [0.92]), capped just below the status bar. */
  snapPoints?: number[];
  /** Which snap index to open at. Default: last (tallest). */
  initialSnapIndex?: number;
  /** `extend` keeps the sheet in place under the keyboard, for content that pads itself above it. */
  keyboardBehavior?: "interactive" | "extend";
  /** Off for bodies with their own scrolling editor, so drags there never move the sheet. */
  enableContentPanningGesture?: boolean;
  /** The whole sheet's colour, its handle's strip included (default the card's). */
  backgroundColor?: string;
}

export interface BottomSheetHandle {
  dismiss: () => void;
  snapTo: (index: number) => void;
}

type BottomSheetContextValue = {
  dismiss: () => void;
  locked: boolean;
  setLocked: (locked: boolean) => void;
};

const BottomSheetContext = createContext<BottomSheetContextValue | null>(null);

function useBottomSheetContext() {
  const context = use(BottomSheetContext);
  if (!context) {
    throw new Error("BottomSheet components must be used within a BottomSheet");
  }
  return context;
}

/** Keeps the sheet and its page open while `locked`, for content that closing would lose for good. */
export function useSheetLock(locked: boolean) {
  const setLocked = use(BottomSheetContext)?.setLocked;
  useEffect(() => {
    if (!locked || !setLocked) return;
    setLocked(true);
    // Registered last, so it answers before the sheet's and the page stack's own back handlers.
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => true,
    );
    return () => {
      subscription.remove();
      setLocked(false);
    };
  }, [locked, setLocked]);
}

/** True while the sheet's content refuses to be closed or left. */
export function useIsSheetLocked(): boolean {
  return use(BottomSheetContext)?.locked ?? false;
}

/** False for scroll views that are mounted but not the visible page (e.g. under an in-sheet push). */
const SheetScrollFocusContext = createContext(true);

export function SheetScrollFocusProvider({
  focused,
  children,
}: {
  focused: boolean;
  children: ReactNode;
}) {
  return (
    <SheetScrollFocusContext.Provider value={focused}>
      {children}
    </SheetScrollFocusContext.Provider>
  );
}

/** Registers a scroll view as the sheet's active scrollable only while its page is focused. */
function useSheetScrollFocusEffect(effect: EffectCallback) {
  const focused = use(SheetScrollFocusContext);
  useEffect(() => (focused ? effect() : undefined), [focused, effect]);
}

export function BottomSheetClose({
  onPress,
  accessibilityLabel = "Close",
}: {
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const { theme } = useTheme();
  const { dismiss, locked } = useBottomSheetContext();
  const styles = useMemo(() => createCloseStyles(theme), [theme]);

  return (
    <Pressable
      onPress={onPress ?? dismiss}
      disabled={locked}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        locked && styles.locked,
      ]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
    >
      <Feather
        name="x"
        size={LAYOUT_ICON.close}
        color={theme.colors.foreground}
      />
    </Pressable>
  );
}

export function BottomSheetHeader({
  children,
  showClose = true,
  style,
}: {
  children: ReactNode;
  showClose?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createHeaderStyles(theme), [theme]);

  return (
    <View style={[styles.header, style]}>
      <View style={styles.titleSlot}>{children}</View>
      {showClose ? <BottomSheetClose /> : null}
    </View>
  );
}

BottomSheetHeader.displayName = "BottomSheetHeader";

export function BottomSheetTitle({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createTitleStyles(theme), [theme]);

  return (
    <Text style={[styles.title, style]} numberOfLines={1}>
      {children}
    </Text>
  );
}

export function BottomSheetBody({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createBodyStyles(theme), [theme]);

  return <View style={[styles.body, style]}>{children}</View>;
}

/** What a page may ask of its scroll view, like scrolling to the section a button jumps to. */
export type SheetScrollHandle = {
  scrollTo: (options: { y: number; animated?: boolean }) => void;
};

/** Sheet-aware scroll view: coordinates with the sheet drag inside a sheet, plain scroll view elsewhere. */
export function BottomSheetScrollView({
  children,
  style,
  contentContainerStyle,
  scrollRef,
  ...props
}: ComponentProps<typeof ScrollView> & { scrollRef?: Ref<SheetScrollHandle> }) {
  const sheet = useBottomSheetInternal(true);
  const sheetScroll = useRef<BottomSheetScrollViewMethods>(null);
  const plainScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useImperativeHandle(
    scrollRef,
    () => ({
      scrollTo: (options) => {
        if (sheetScroll.current) sheetScroll.current.scrollTo(options);
        else plainScroll.current?.scrollTo(options);
      },
    }),
    [],
  );
  const shared = {
    keyboardShouldPersistTaps: "handled" as const,
    keyboardDismissMode: "on-drag" as const,
    showsVerticalScrollIndicator: false,
    ...props,
    style: [scrollViewStyles.scroll, style],
    contentContainerStyle,
  };

  if (sheet) {
    return (
      <GorhomBottomSheetScrollView
        {...shared}
        ref={sheetScroll}
        focusHook={useSheetScrollFocusEffect}
      >
        {children}
      </GorhomBottomSheetScrollView>
    );
  }

  return (
    <ScrollView {...shared} ref={plainScroll}>
      {children}
    </ScrollView>
  );
}

BottomSheetScrollView.displayName = "BottomSheetScrollView";

/** Registers focused drawer inputs so the sheet can keep its content above the keyboard. */
export function BottomSheetTextInput(props: SheetTextInputProps) {
  const sheet = useBottomSheetInternal(true);
  if (sheet) return <GorhomTextInput {...props} />;
  return <TextInput {...props} />;
}

export function BottomSheetFooter({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createFooterStyles(theme), [theme]);
  const paddingBottom = Math.max(insets.bottom, FOOTER_BASE_PADDING);

  return (
    <View style={[styles.footer, style]}>
      <View style={{ paddingBottom }}>{children}</View>
    </View>
  );
}

BottomSheetFooter.displayName = "BottomSheetFooter";

function SheetBackdrop({
  animatedIndex,
  style,
  maxOpacity,
  lastIndex,
  onPress,
}: BottomSheetBackdropProps & {
  maxOpacity: number;
  lastIndex: number;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  const animatedStyle = useAnimatedStyle(() => ({
    opacity:
      lastIndex > 0
        ? interpolate(
            animatedIndex.value,
            [-1, 0, lastIndex],
            [0, maxOpacity * PARTIAL_SNAP_SCRIM, maxOpacity],
            Extrapolation.CLAMP,
          )
        : interpolate(
            animatedIndex.value,
            [-1, 0],
            [0, maxOpacity],
            Extrapolation.CLAMP,
          ),
  }));

  return (
    <Animated.View style={[style, { backgroundColor: theme.colors.overlay }, animatedStyle]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="Close sheet"
      />
    </Animated.View>
  );
}

interface SheetPresentation {
  visible: boolean;
  presentKey?: number;
  session: number;
  /** Gorhom has finished closing this session, so it can unmount. */
  settled: boolean;
}

/** A late close from a replaced session must not unmount the sheet that replaced it. */
function settleSession(session: number) {
  return (current: SheetPresentation): SheetPresentation =>
    current.session === session ? { ...current, settled: true } : current;
}

export function BottomSheet({
  ref,
  visible,
  onDismiss,
  onCloseComplete,
  presentKey,
  children,
  snapPoints: snapPointsProp = [0.92],
  initialSnapIndex,
  keyboardBehavior = "interactive",
  enableContentPanningGesture = true,
  backgroundColor,
}: BottomSheetProps & { ref?: Ref<BottomSheetHandle> }) {
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme, backgroundColor ?? theme.colors.card), [theme, backgroundColor]);
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const sheetRef = useRef<GorhomBottomSheet>(null);
  // Every open is a fresh Gorhom sheet keyed by session; a close slides it out with touches passing through, then unmounts it.
  const [presentation, setPresentation] = useState<SheetPresentation>({
    visible: false,
    session: 0,
    settled: true,
  });
  const [closing, setClosing] = useState(false);
  const [locked, setLocked] = useState(false);
  if (
    presentation.visible !== visible ||
    (visible && presentation.presentKey !== presentKey)
  ) {
    setPresentation((current) =>
      visible
        ? { visible, presentKey, session: current.session + 1, settled: false }
        : { ...current, visible },
    );
    setClosing(false);
  }
  const { session, settled } = presentation;
  const mounted = presentation.visible || !settled;
  const exiting = !presentation.visible && !settled;
  const interactive = presentation.visible && !closing;
  const keyboardVisibleRef = useRef(false);
  const visibleRef = useRef(visible);
  const lockedRef = useRef(locked);
  const sessionRef = useRef(session);
  const onCloseCompleteRef = useRef(onCloseComplete);
  // Keeps requestClose stable so the back handler isn't re-registered above in-sheet page handlers.
  const onDismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    visibleRef.current = visible;
    lockedRef.current = locked;
    sessionRef.current = session;
    onCloseCompleteRef.current = onCloseComplete;
    onDismissRef.current = onDismiss;
  });
  const overlayMaxOpacity = isDark ? OVERLAY_DARK : OVERLAY_LIGHT;

  const handleClosed = useCallback(() => {
    // Still visible means the whole sheet is being torn down open (parent unmount or keyed remount), not closed.
    if (visibleRef.current) return;
    Keyboard.dismiss();
    onCloseCompleteRef.current?.();
  }, []);

  const topInset = insets.top + SHEET_TOP_GAP;
  const maxSnapFraction =
    screenHeight > 0
      ? Math.min(0.96, (screenHeight - topInset) / screenHeight)
      : 0.92;
  const snapPoints = useMemo(
    () =>
      [...snapPointsProp]
        .map((p) => Math.min(p, maxSnapFraction))
        .sort((a, b) => a - b)
        .map((p) => `${Math.round(p * 1000) / 10}%`),
    [snapPointsProp, maxSnapFraction],
  );
  const lastIndex = snapPoints.length - 1;
  const openIndex =
    initialSnapIndex !== undefined
      ? Math.min(initialSnapIndex, lastIndex)
      : lastIndex;

  const requestClose = useCallback(() => {
    Keyboard.dismiss();
    if (lockedRef.current) return;
    onDismissRef.current();
  }, []);

  // Backdrop, button and programmatic closes slide out like a swipe; forceClose keeps a keyboard hide from reopening it.
  useEffect(() => {
    if (!exiting) return;
    Keyboard.dismiss();
    sheetRef.current?.forceClose();
    const fallback = setTimeout(
      () => setPresentation(settleSession(session)),
      SHEET_CLOSE_FALLBACK_MS,
    );
    return () => clearTimeout(fallback);
  }, [exiting, session]);

  const snapTo = useCallback(
    (index: number) => {
      // A swipe settled the session; reopening it (e.g. Keep Editing) must slide out again on the next close.
      setPresentation((current) =>
        current.visible && current.settled
          ? { ...current, settled: false }
          : current,
      );
      sheetRef.current?.snapToIndex(Math.max(0, Math.min(index, lastIndex)));
    },
    [lastIndex],
  );

  useImperativeHandle(ref, () => ({ dismiss: requestClose, snapTo }), [
    requestClose,
    snapTo,
  ]);

  const contextValue = useMemo(
    (): BottomSheetContextValue => ({
      dismiss: requestClose,
      locked,
      setLocked,
    }),
    [locked, requestClose],
  );

  // Grow to the tallest snap when the snap list itself changes (e.g. bulk mail more → move).
  const snapKey = snapPoints.join(",");
  const lastSnapKeyRef = useRef(snapKey);
  useEffect(() => {
    if (lastSnapKeyRef.current === snapKey) return;
    lastSnapKeyRef.current = snapKey;
    if (visibleRef.current) {
      sheetRef.current?.snapToIndex(lastIndex);
    }
  }, [snapKey, lastIndex]);

  useEffect(() => {
    if (!visible) {
      keyboardVisibleRef.current = false;
      return;
    }
    const showEvent =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s1 = Keyboard.addListener(showEvent, () => {
      keyboardVisibleRef.current = true;
    });
    const s2 = Keyboard.addListener(hideEvent, () => {
      keyboardVisibleRef.current = false;
    });
    return () => {
      s1.remove();
      s2.remove();
    };
  }, [visible]);

  const handleHardwareBack = useEffectEvent(() => {
    if (keyboardVisibleRef.current) {
      Keyboard.dismiss();
      return true;
    }
    requestClose();
    return true;
  });

  // Registered once per open, so in-sheet page handlers added later stay on top of it.
  useEffect(() => {
    if (!visible) {
      return;
    }
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      handleHardwareBack,
    );
    return () => subscription.remove();
  }, [visible]);

  // Callbacks from a replaced session can land after it unmounts; only the current session counts.
  const sessionCallbacks = useMemo(() => {
    const isCurrent = () => sessionRef.current === session;
    return {
      onAnimate: (_fromIndex: number, toIndex: number) => {
        if (!isCurrent()) return;
        // Gorhom reports a close target on swipe release; taps pass through while the spring settles.
        setClosing(toIndex < 0);
      },
      onClose: () => {
        if (!isCurrent()) return;
        setPresentation(settleSession(session));
        if (!visibleRef.current) return;
        // A swipe that was already under way when the content locked comes back.
        if (lockedRef.current) snapTo(lastIndex);
        else requestClose();
      },
    };
  }, [session, requestClose, snapTo, lastIndex]);

  const handleOverlayPress = useCallback(() => {
    if (keyboardVisibleRef.current) {
      Keyboard.dismiss();
      return;
    }
    requestClose();
  }, [requestClose]);

  const { body, footer, header } = useMemo(
    () => splitSheetChildren(children),
    [children],
  );
  const headerless = header == null;

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <SheetBackdrop
        {...props}
        maxOpacity={overlayMaxOpacity}
        lastIndex={lastIndex}
        onPress={handleOverlayPress}
      />
    ),
    [overlayMaxOpacity, lastIndex, handleOverlayPress],
  );

  const renderBackground = useCallback(
    ({ style }: BottomSheetBackgroundProps) => (
      <View style={[style, styles.background]} />
    ),
    [styles.background],
  );

  const renderHandle = useCallback(
    () => (
      <View
        style={[
          styles.handleArea,
          headerless ? styles.headerless : null,
        ]}
      >
        <View style={styles.handlePill} />
      </View>
    ),
    [styles, headerless],
  );

  if (!mounted) return null;

  return (
    <BottomSheetContext.Provider value={contextValue}>
      <SheetCloseNotifier onClosed={handleClosed} />
      <View
        style={styles.wrapper}
        pointerEvents={interactive ? "box-none" : "none"}
        accessibilityViewIsModal={interactive}
        accessibilityElementsHidden={!interactive}
      >
        <GorhomBottomSheet
          key={session}
          ref={sheetRef}
          index={openIndex}
          snapPoints={snapPoints}
          enableDynamicSizing={false}
          enableContentPanningGesture={enableContentPanningGesture}
          enableHandlePanningGesture
          enablePanDownToClose={!locked}
          animateOnMount
          animationConfigs={reduceMotion ? SHEET_REDUCED : SHEET_SPRING}
          enableOverDrag={!reduceMotion}
          topInset={topInset}
          failOffsetX={PAN_FAIL_OFFSET_X}
          activeOffsetY={PAN_ACTIVE_OFFSET_Y}
          keyboardBehavior={keyboardBehavior}
          keyboardBlurBehavior="restore"
          android_keyboardInputMode="adjustResize"
          backdropComponent={renderBackdrop}
          backgroundComponent={renderBackground}
          handleComponent={renderHandle}
          onClose={sessionCallbacks.onClose}
          onAnimate={sessionCallbacks.onAnimate}
          style={styles.sheetShadow}
          // Gorhom makes the whole sheet one accessibility element, which hides every control inside from VoiceOver.
          accessible={false}
        >
          <SheetViewport>
            {header}
            <View style={styles.bodySlot}>{body}</View>
            {footer}
          </SheetViewport>
        </GorhomBottomSheet>
      </View>
    </BottomSheetContext.Provider>
  );
}

/** Reports a finished close when the open sheet unmounts, so the next sheet or route never renders alongside it. */
function SheetCloseNotifier({ onClosed }: { onClosed: () => void }) {
  useEffect(() => onClosed, [onClosed]);
  return null;
}

function createStyles(theme: ThemeTokens, backgroundColor: string) {
  return StyleSheet.create({
    wrapper: {
      ...StyleSheet.absoluteFill,
      zIndex: LAYER_Z.sheet,
    } as ViewStyle,

    background: {
      backgroundColor,
      borderTopLeftRadius: theme.borderRadius.sheet,
      borderTopRightRadius: theme.borderRadius.sheet,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      overflow: "hidden",
    },

    sheetShadow: {
      // iOS derives a shadow from content every frame unless the view is opaque.
      backgroundColor,
      borderTopLeftRadius: theme.borderRadius.sheet,
      borderTopRightRadius: theme.borderRadius.sheet,
      ...(Platform.OS === "ios"
        ? {
            shadowColor: theme.colors.overlay,
            shadowOffset: { width: 0, height: -2 },
            shadowOpacity: 0.18,
            shadowRadius: 24,
          }
        : { elevation: 24 }),
    },

    handleArea: {
      alignItems: "center",
      justifyContent: "center",
      paddingTop: 10,
      paddingBottom: 4,
    } as ViewStyle,

    headerless: {
      paddingBottom: 12,
    } as ViewStyle,

    handlePill: {
      width: HANDLE_PILL_WIDTH,
      height: HANDLE_PILL_HEIGHT,
      borderRadius: 3,
      backgroundColor: theme.colors.mutedForeground + "99",
    } as ViewStyle,

    bodySlot: {
      flex: 1,
      minHeight: 0,
    },
  });
}

function createHeaderStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
      paddingVertical: theme.spacing["3"],
      backgroundColor: theme.colors.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    } as ViewStyle,
    titleSlot: {
      flex: 1,
      minWidth: 0,
    } as ViewStyle,
  });
}

function createTitleStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    title: {
      fontSize: theme.typography.fontSize.xl.size,
      lineHeight: theme.typography.fontSize.xl.lineHeight,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    } as TextStyle,
  });
}

function createBodyStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    body: {
      paddingHorizontal: theme.spacing["4"],
    } as ViewStyle,
  });
}

function createFooterStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      backgroundColor: theme.colors.card,
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["4"],
    } as ViewStyle,
  });
}

function createCloseStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    button: layoutSideSlot(theme),
    pressed: { opacity: 0.6 } as ViewStyle,
    locked: { opacity: 0.4 } as ViewStyle,
  });
}

const scrollViewStyles = StyleSheet.create({
  scroll: {
    flex: 1,
    minHeight: 0,
  },
});
