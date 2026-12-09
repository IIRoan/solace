import React, { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Feather } from "@expo/vector-icons";
import Animated, {
  Easing,
  FadeOut,
  SlideOutDown,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import {
  LIST_STAGES,
  LIST_STAGE_LABELS,
  afterPaint,
  listSectionIcon,
  listSectionOf,
  type ListIdea,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor } from "../../lib/calendar-color-utils";
import { LIST_SECTION_FEATHER, LIST_STAGE_FEATHER } from "../../lib/list-section-icons";
import {
  dropNearness,
  dropSlotIndex,
  dropStageCenter,
  dropStageIndex,
  type ListBox,
  type ListSlot,
} from "../../lib/lists-sheet";
import { ListIdeaTile } from "./ListIdeaTile";

const LIFT_DELAY_MS = 280;
const LIFT_MS = 150;
const LAND_MS = 200;
const BACK_SPRING = { damping: 20, stiffness: 240 };
const RISE_MS = 220;
const DRAWER_START = 200;
const HOVER_MS = 120;
/** How far above the finger the chip rides, so the column under it stays readable. */
const CHIP_RISE = 62;
const CHIP_HEIGHT = 40;
const NO_BOX: ListBox = { x: 0, y: 0, width: 0, height: 0 };

type Lifted = { idea: ListIdea; origin: ListBox; slots: ListSlot[] };
type TileView = ComponentRef<typeof View>;

function measure(view: TileView) {
  return new Promise<ListBox>((resolve) => view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height })));
}

/** Long-press dragging of the shown tiles onto another tile, to take its place, or onto a stage in the dock that rises meanwhile; `onDrop` saves the place. */
export function useListDrag(shown: readonly ListIdea[], onDrop: (idea: ListIdea, stage: ListStage, index: number) => void) {
  const pageRef = useRef<TileView>(null);
  const tiles = useRef(new Map<string, TileView>());
  // Cleared on release, so a pick-up still measuring then never opens the dock after the finger is gone.
  const held = useRef(false);
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const [open, setOpen] = useState(false);
  const values = {
    page: useSharedValue({ x: 0, y: 0 }),
    origin: useSharedValue(NO_BOX),
    dock: useSharedValue(NO_BOX),
    slots: useSharedValue<ListSlot[]>([]),
    dx: useSharedValue(0),
    dy: useSharedValue(0),
    fingerX: useSharedValue(0),
    fingerY: useSharedValue(0),
    near: useSharedValue(0),
    hover: useSharedValue(-1),
    slot: useSharedValue(-1),
    lift: useSharedValue(0),
    land: useSharedValue(0),
  };

  /** Closes the dock and dim as the finger lets go anywhere but a stage, while the tile itself glides back or into place. */
  const letGo = () => {
    held.current = false;
    setOpen(false);
  };

  const putBack = () => {
    letGo();
    setLifted(null);
    values.dx.value = 0;
    values.dy.value = 0;
    values.near.value = 0;
    values.lift.value = 0;
    values.land.value = 0;
    values.hover.value = -1;
    values.slot.value = -1;
    values.slots.value = [];
  };

  const pickUp = (idea: ListIdea) => {
    const page = pageRef.current;
    if (!page) return;
    held.current = true;
    Haptics.selectionAsync().catch(() => undefined);
    const views = shown.flatMap((item, index) => {
      const view = tiles.current.get(item.id);
      return view ? [{ id: item.id, index, view }] : [];
    });
    const placed = Promise.all(views.map(async ({ id, index, view }) => ({ id, index, box: await measure(view) })));
    Promise.all([measure(page), placed])
      .then(([pageBox, boxes]) => {
        const all = boxes.map(({ id, index, box }) => ({ id, slot: { ...box, x: box.x - pageBox.x, y: box.y - pageBox.y, index } }));
        const origin = all.find(({ id }) => id === idea.id)?.slot;
        if (!origin || !held.current) return;
        const slots = all.filter(({ id }) => id !== idea.id).map(({ slot }) => slot);
        values.page.value = { x: pageBox.x, y: pageBox.y };
        values.origin.value = origin;
        values.slots.value = slots;
        setLifted({ idea, origin, slots });
        setOpen(true);
      })
      .catch(() => undefined);
  };

  const drop = (idea: ListIdea, stage: ListStage, index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    onDrop(idea, stage, index);
    const title = idea.content?.title ?? "Idea";
    AccessibilityInfo.announceForAccessibility(
      stage === idea.content?.stage ? `${title} moved to place ${index + 1}` : `${title} moved to ${LIST_STAGE_LABELS[stage]}`,
    );
    putBack();
  };

  /** Registers a shown tile so a pick-up can measure where every tile sits. */
  const register = (id: string) => (view: TileView | null) => {
    if (!view) return;
    tiles.current.set(id, view);
    return () => {
      tiles.current.delete(id);
    };
  };

  return { pageRef, register, lifted, open, values, pickUp, letGo, putBack, drop };
}

export type ListDrag = Omit<ReturnType<typeof useListDrag>, "pageRef">;

/** A board tile that lifts after a long press and follows the finger; it stays behind faintly until dropped. */
export function DraggableIdeaTile({
  idea,
  sections,
  drag,
  onPress,
  onStep,
}: {
  idea: ListIdea;
  sections: readonly ListSection[];
  drag: ListDrag;
  onPress: () => void;
  onStep?: () => void;
}) {
  const { page, origin, dock, slots, dx, dy, fingerX, fingerY, near, hover, slot, lift, land } = drag.values;
  const stage = idea.content?.stage;
  const from = stage ? LIST_STAGES.indexOf(stage) : -1;
  const pickUp = () => drag.pickUp(idea);
  const dropOnStage = (index: number) => {
    const target = LIST_STAGES[index];
    if (target) drag.drop(idea, target, 0);
  };
  const dropInPlace = (index: number) => {
    if (stage) drag.drop(idea, stage, index);
  };

  const pan = Gesture.Pan()
    .enabled(from >= 0)
    .activateAfterLongPress(LIFT_DELAY_MS)
    .onStart(() => {
      dx.value = 0;
      dy.value = 0;
      near.value = 0;
      land.value = 0;
      lift.value = withTiming(1, { duration: LIFT_MS });
      scheduleOnRN(pickUp);
    })
    .onUpdate((event) => {
      dx.value = event.translationX;
      dy.value = event.translationY;
      const x = event.absoluteX - page.value.x;
      const y = event.absoluteY - page.value.y;
      fingerX.value = x;
      fingerY.value = y;
      near.value = dropNearness(dock.value, y);
      const index = dropStageIndex(dock.value, x, y);
      hover.value = index === from ? -1 : index;
      slot.value = index >= 0 ? -1 : dropSlotIndex(slots.value, x, y);
    })
    .onEnd((_event, success) => {
      const index = success ? hover.value : -1;
      const place = success ? slot.value : -1;
      hover.value = -1;
      slot.value = -1;
      const box = origin.value;
      if (index >= 0) {
        // The chip flies into its column and shrinks away there.
        const target = dropStageCenter(dock.value, index);
        fingerX.value = withTiming(target.x, { duration: LAND_MS });
        fingerY.value = withTiming(target.y, { duration: LAND_MS });
        land.value = withTiming(1, { duration: LAND_MS }, (finished) => {
          if (finished) scheduleOnRN(dropOnStage, index);
        });
        return;
      }
      scheduleOnRN(drag.letGo);
      near.value = withTiming(0, { duration: LIFT_MS });
      const target = slots.value.find((candidate) => candidate.index === place);
      if (target) {
        lift.value = withTiming(0, { duration: LAND_MS });
        dx.value = withTiming(target.x - box.x, { duration: LAND_MS });
        dy.value = withTiming(target.y - box.y, { duration: LAND_MS }, (finished) => {
          if (finished) scheduleOnRN(dropInPlace, place);
        });
        return;
      }
      lift.value = withTiming(0, { duration: LIFT_MS });
      dx.value = withSpring(0, BACK_SPRING);
      dy.value = withSpring(0, BACK_SPRING, (finished) => {
        if (finished) scheduleOnRN(drag.putBack);
      });
    });

  return (
    <GestureDetector gesture={pan}>
      <View ref={drag.register(idea.id)} collapsable={false} style={drag.lifted?.idea.id === idea.id ? gapStyle.gap : undefined}>
        <ListIdeaTile idea={idea} sections={sections} onPress={onPress} onStep={onStep} />
      </View>
    </GestureDetector>
  );
}

function LiftedCopy({
  lifted,
  values,
  sections,
}: {
  lifted: Lifted;
  values: ListDrag["values"];
  sections: readonly ListSection[];
}) {
  const { dx, dy, lift, near } = values;
  // On the way down to the dock the tile shrinks and fades into its chip.
  const motion = useAnimatedStyle(() => ({
    opacity: 1 - near.value,
    transform: [
      { translateX: dx.value },
      { translateY: dy.value },
      { scale: (1 + 0.04 * lift.value) * (1 - 0.45 * near.value) },
    ],
  }));
  const { origin } = lifted;
  return (
    <Animated.View
      style={[gapStyle.copy, { left: origin.x, top: origin.y, width: origin.width }, motion]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <ListIdeaTile idea={lifted.idea} sections={sections} onPress={() => undefined} />
    </Animated.View>
  );
}

/** The lifted idea as a small chip riding above the finger near the dock, its section's icon and colour beside its title. */
function LiftedChip({ lifted, values, sections }: { lifted: Lifted; values: ListDrag["values"]; sections: readonly ListSection[] }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { fingerX, fingerY, near, land } = values;
  const width = useSharedValue(0);
  const motion = useAnimatedStyle(() => ({
    opacity: near.value * (1 - land.value),
    transform: [
      { translateX: fingerX.value - width.value / 2 },
      { translateY: fingerY.value - CHIP_RISE * (1 - land.value) - CHIP_HEIGHT / 2 },
      { scale: (0.8 + 0.2 * near.value) * (1 - 0.6 * land.value) },
    ],
  }));
  const content = lifted.idea.content;
  const section = content ? listSectionOf(sections, content.kind) : null;
  const tint = resolveEventBlockColor(section?.color, theme);
  return (
    <Animated.View
      style={[styles.chip, { backgroundColor: tint.bg }, motion]}
      onLayout={(event) => width.set(event.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {section ? <Feather name={LIST_SECTION_FEATHER[listSectionIcon(section)]} size={14} color={tint.fg} /> : null}
      <Text style={[styles.chipLabel, { color: tint.fg }]} numberOfLines={1}>
        {content?.title ?? "Idea"}
      </Text>
    </Animated.View>
  );
}

/** An outline around the tile the lifted one would take the place of. */
function SlotMarker({ slot, current, styles }: { slot: ListSlot; current: SharedValue<number>; styles: DragStyles }) {
  const shown = useAnimatedStyle(() => ({
    opacity: withTiming(current.value === slot.index ? 1 : 0, { duration: 120 }),
  }));
  return <Animated.View style={[styles.marker, { left: slot.x, top: slot.y, width: slot.width, height: slot.height }, shown]} />;
}

/** One stage's column in the dock; under the finger it turns solid, like the stage switch's pill, and rises a little. */
function DropColumn({
  index,
  stage,
  count,
  current,
  hover,
  theme,
  styles,
}: {
  index: number;
  stage: ListStage;
  count: number;
  current: boolean;
  hover: SharedValue<number>;
  theme: ThemeTokens;
  styles: DragStyles;
}) {
  const on = useDerivedValue(() => withTiming(hover.value === index ? 1 : 0, { duration: HOVER_MS }));
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: -6 * on.value }] }));
  const solid = useAnimatedStyle(() => ({ opacity: on.value }));
  const plain = useAnimatedStyle(() => ({ opacity: 1 - on.value }));
  const icon = LIST_STAGE_FEATHER[stage];
  const label = LIST_STAGE_LABELS[stage];
  return (
    <Animated.View style={[styles.column, current && styles.columnCurrent, rise]}>
      <Animated.View style={[styles.fill, styles.columnSolid, solid]} />
      <Animated.View style={[styles.face, plain]}>
        <Feather name={icon} size={18} color={current ? theme.colors.mutedForeground : theme.colors.foreground} />
        <Text style={[styles.label, current && styles.labelCurrent]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={styles.count}>{current ? "Here" : count}</Text>
      </Animated.View>
      {current ? null : (
        <Animated.View style={[styles.fill, styles.face, solid]}>
          <Feather name={icon} size={18} color={theme.colors.card} />
          <Text style={[styles.label, styles.onSolid]} numberOfLines={1}>
            {label}
          </Text>
          <Text style={[styles.count, styles.countOnSolid]}>{count}</Text>
        </Animated.View>
      )}
    </Animated.View>
  );
}

/** The five stages a lifted tile can be dropped on, Done even while it is hidden, as columns side by side in a short drawer that rises from the foot of the dimmed page. */
function DropDock({ lifted, values, counts }: { lifted: Lifted; values: ListDrag["values"]; counts: Record<ListStage, number> }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const boxes = useRef({ drawer: NO_BOX, dock: NO_BOX });
  const height = useSharedValue(DRAWER_START);
  const risen = useSharedValue(reduceMotion ? 1 : 0);
  useEffect(() => {
    if (reduceMotion) return;
    return afterPaint(() => {
      risen.value = withTiming(1, { duration: RISE_MS, easing: Easing.out(Easing.cubic) });
    });
  }, [reduceMotion, risen]);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - risen.value) * height.value }] }));
  // The columns' box on the page is the drawer's place plus the columns' place inside it.
  const publish = () => {
    const { drawer, dock } = boxes.current;
    if (drawer.width > 0 && dock.width > 0) {
      values.dock.set({ x: drawer.x + dock.x, y: drawer.y + dock.y, width: dock.width, height: dock.height });
    }
  };
  return (
    <Animated.View
      exiting={SlideOutDown.duration(160)}
      style={[styles.drawer, { paddingBottom: insets.bottom + theme.spacing["3"] }, slide]}
      onLayout={(event) => {
        boxes.current.drawer = event.nativeEvent.layout;
        height.set(event.nativeEvent.layout.height);
        publish();
      }}
    >
      <View style={styles.grabber} />
      <View
        style={styles.dock}
        onLayout={(event) => {
          boxes.current.dock = event.nativeEvent.layout;
          publish();
        }}
      >
        {LIST_STAGES.map((stage, index) => (
          <DropColumn
            key={stage}
            index={index}
            stage={stage}
            count={counts[stage]}
            current={stage === lifted.idea.content?.stage}
            hover={values.hover}
            theme={theme}
            styles={styles}
          />
        ))}
      </View>
    </Animated.View>
  );
}

function Dim({ styles }: { styles: DragStyles }) {
  const fade = useFadeInAfterPaint(RISE_MS);
  return (
    <Animated.View exiting={FadeOut.duration(140)} style={[StyleSheet.absoluteFill, fade]}>
      <View style={[StyleSheet.absoluteFill, styles.dim]} />
    </Animated.View>
  );
}

/** The dimmed page, the places the lifted tile can take, the stage dock and the tile or its chip, while a tile is dragged. */
export function ListDragLayer({
  drag,
  counts,
  sections,
}: {
  drag: ListDrag;
  counts: Record<ListStage, number>;
  sections: readonly ListSection[];
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { lifted, open, values } = drag;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {lifted && open ? <Dim styles={styles} /> : null}
      {lifted?.slots.map((slot) => <SlotMarker key={slot.index} slot={slot} current={values.slot} styles={styles} />)}
      {lifted && open ? <DropDock lifted={lifted} values={values} counts={counts} /> : null}
      {lifted ? <LiftedCopy lifted={lifted} values={values} sections={sections} /> : null}
      {lifted ? <LiftedChip lifted={lifted} values={values} sections={sections} /> : null}
    </View>
  );
}

const gapStyle = StyleSheet.create({
  gap: { opacity: 0.35 },
  copy: { position: "absolute" },
});

type DragStyles = ReturnType<typeof createStyles>;

function createStyles(theme: ThemeTokens) {
  const view = {
    drawer: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      paddingTop: 10,
      paddingHorizontal: theme.spacing["3"],
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      backgroundColor: theme.colors.card,
    },
    grabber: {
      alignSelf: "center",
      width: 36,
      height: 4,
      marginBottom: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.border,
    },
    dock: {
      flexDirection: "row",
      gap: 6,
    },
    column: {
      flex: 1,
      height: 96,
      borderRadius: 18,
      overflow: "hidden",
      backgroundColor: theme.colors.muted,
    },
    columnCurrent: {
      borderWidth: 1.5,
      borderStyle: "dashed",
      borderColor: theme.colors.border,
      backgroundColor: "transparent",
    },
    columnSolid: {
      backgroundColor: theme.colors.foreground,
    },
    face: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingHorizontal: 2,
    },
    fill: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    },
    chip: {
      position: "absolute",
      top: 0,
      left: 0,
      maxWidth: 220,
      height: CHIP_HEIGHT,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["3"],
      borderRadius: 14,
    },
    dim: {
      backgroundColor: theme.colors.overlay,
      opacity: 0.35,
    },
    marker: {
      position: "absolute",
      borderWidth: 2,
      borderColor: theme.colors.primaryBase,
      borderRadius: theme.borderRadius["2xl"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    label: {
      fontSize: 12.5,
      lineHeight: 16,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    labelCurrent: {
      color: theme.colors.mutedForeground,
    },
    onSolid: {
      color: theme.colors.card,
    },
    count: {
      fontSize: 11.5,
      lineHeight: 15,
      fontVariant: ["tabular-nums"],
      color: theme.colors.mutedForeground,
    },
    countOnSolid: {
      color: theme.colors.card,
      opacity: 0.7,
    },
    chipLabel: {
      flexShrink: 1,
      fontSize: 13,
      lineHeight: 17,
      fontWeight: "600",
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
