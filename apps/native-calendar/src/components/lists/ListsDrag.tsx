import React, { useMemo, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import * as Haptics from "expo-haptics";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeOutDown,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { LIST_STAGES, LIST_STAGE_LABELS, type ListIdea, type ListSection, type ListStage } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { dropSlotIndex, dropStageCenter, dropStageIndex, type ListBox, type ListSlot } from "../../lib/lists-sheet";
import { ListIdeaTile } from "./ListIdeaTile";

const LIFT_DELAY_MS = 280;
const LIFT_MS = 150;
const LAND_MS = 200;
const BACK_SPRING = { damping: 20, stiffness: 240 };
const NO_BOX: ListBox = { x: 0, y: 0, width: 0, height: 0 };

type Lifted = { idea: ListIdea; origin: ListBox; slots: ListSlot[] };
type TileView = ComponentRef<typeof View>;

function measure(view: TileView) {
  return new Promise<ListBox>((resolve) => view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height })));
}

/** Long-press dragging of the shown tiles onto another tile, to take its place, or onto a bar of the four stages; `onDrop` saves the place. */
export function useListDrag(shown: readonly ListIdea[], onDrop: (idea: ListIdea, stage: ListStage, index: number) => void) {
  const pageRef = useRef<TileView>(null);
  const tiles = useRef(new Map<string, TileView>());
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const values = {
    page: useSharedValue({ x: 0, y: 0 }),
    origin: useSharedValue(NO_BOX),
    bar: useSharedValue(NO_BOX),
    slots: useSharedValue<ListSlot[]>([]),
    dx: useSharedValue(0),
    dy: useSharedValue(0),
    hover: useSharedValue(-1),
    slot: useSharedValue(-1),
    lift: useSharedValue(0),
    land: useSharedValue(0),
  };

  const putBack = () => {
    setLifted(null);
    values.dx.value = 0;
    values.dy.value = 0;
    values.lift.value = 0;
    values.land.value = 0;
    values.hover.value = -1;
    values.slot.value = -1;
    values.slots.value = [];
  };

  const pickUp = (idea: ListIdea) => {
    const page = pageRef.current;
    if (!page) return;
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
        if (!origin) return;
        const slots = all.filter(({ id }) => id !== idea.id).map(({ slot }) => slot);
        values.page.value = { x: pageBox.x, y: pageBox.y };
        values.origin.value = origin;
        values.slots.value = slots;
        setLifted({ idea, origin, slots });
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

  return { pageRef, register, lifted, values, pickUp, putBack, drop };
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
  const { page, origin, bar, slots, dx, dy, hover, slot, lift, land } = drag.values;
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
      land.value = 0;
      lift.value = withTiming(1, { duration: LIFT_MS });
      scheduleOnRN(pickUp);
    })
    .onUpdate((event) => {
      dx.value = event.translationX;
      dy.value = event.translationY;
      const x = event.absoluteX - page.value.x;
      const y = event.absoluteY - page.value.y;
      const index = dropStageIndex(bar.value, x, y);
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
        const target = dropStageCenter(bar.value, index);
        dx.value = withTiming(target.x - box.x - box.width / 2, { duration: LAND_MS });
        dy.value = withTiming(target.y - box.y - box.height / 2, { duration: LAND_MS });
        land.value = withTiming(1, { duration: LAND_MS }, (finished) => {
          if (finished) scheduleOnRN(dropOnStage, index);
        });
        return;
      }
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
  const { dx, dy, lift, land } = values;
  const motion = useAnimatedStyle(() => ({
    opacity: 1 - land.value,
    transform: [
      { translateX: dx.value },
      { translateY: dy.value },
      { scale: (1 + 0.04 * lift.value) * (1 - 0.8 * land.value) },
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

/** An outline around the tile the lifted one would take the place of. */
function SlotMarker({ slot, current, styles }: { slot: ListSlot; current: SharedValue<number>; styles: DragStyles }) {
  const shown = useAnimatedStyle(() => ({
    opacity: withTiming(current.value === slot.index ? 1 : 0, { duration: 120 }),
  }));
  return <Animated.View style={[styles.marker, { left: slot.x, top: slot.y, width: slot.width, height: slot.height }, shown]} />;
}

function DropSegment({
  index,
  stage,
  count,
  current,
  hover,
  styles,
}: {
  index: number;
  stage: ListStage;
  count: number;
  current: boolean;
  hover: SharedValue<number>;
  styles: DragStyles;
}) {
  const highlight = useAnimatedStyle(() => ({
    opacity: withTiming(hover.value === index ? 1 : 0, { duration: 120 }),
  }));
  return (
    <View style={[styles.segment, current && styles.segmentCurrent]}>
      <Animated.View style={[styles.segmentHover, highlight]} />
      <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
        {LIST_STAGE_LABELS[stage]}
        <Text style={styles.count}> {count}</Text>
      </Text>
    </View>
  );
}

/** The five stages a lifted tile can be dropped on, Done even while it is hidden, pinned to the foot of the page so they are in reach wherever it is scrolled. */
function DropBar({ lifted, values, counts }: { lifted: Lifted; values: ListDrag["values"]; counts: Record<ListStage, number> }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const fade = useFadeInAfterPaint(160);
  return (
    <Animated.View
      exiting={FadeOutDown.duration(140)}
      style={[styles.bar, { bottom: insets.bottom + theme.spacing["3"] }, fade]}
      onLayout={(event) => {
        values.bar.set(event.nativeEvent.layout);
      }}
    >
      {LIST_STAGES.map((stage, index) => (
        <DropSegment
          key={stage}
          index={index}
          stage={stage}
          count={counts[stage]}
          current={stage === lifted.idea.content?.stage}
          hover={values.hover}
          styles={styles}
        />
      ))}
    </Animated.View>
  );
}

/** The lifted tile, the places it can take and the drop bar, above the page while a tile is dragged. */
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
  const { lifted, values } = drag;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {lifted?.slots.map((slot) => <SlotMarker key={slot.index} slot={slot} current={values.slot} styles={styles} />)}
      {lifted ? <LiftedCopy lifted={lifted} values={values} sections={sections} /> : null}
      {lifted ? <DropBar lifted={lifted} values={values} counts={counts} /> : null}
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
    bar: {
      position: "absolute",
      left: theme.spacing["4"],
      right: theme.spacing["4"],
      flexDirection: "row",
      gap: theme.spacing["1"],
      padding: 3,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    segment: {
      flex: 1,
      minWidth: 0,
      minHeight: 52,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.full,
      paddingHorizontal: theme.spacing["1"],
    },
    segmentCurrent: {
      opacity: 0.45,
    },
    marker: {
      position: "absolute",
      borderWidth: 2,
      borderColor: theme.colors.primaryBase,
      borderRadius: theme.borderRadius["2xl"],
    },
    segmentHover: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.background,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    label: {
      fontSize: 14,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    count: {
      fontWeight: "400",
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
