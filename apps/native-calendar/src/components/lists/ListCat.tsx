import React, { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import { scheduleOnRN } from "react-native-worklets";
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import {
  LIST_CAT_DRAWING,
  LIST_CAT_GREETING,
  LIST_CAT_VERDICT,
  LIST_STAGE_LABELS,
  afterPaint,
  listCatRoom,
  listCatScene,
  listSectionIcon,
  type ListCatRoom,
  type ListCatTrack,
  type ListCatWish,
  type ListIdea,
  type ListSection,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { BottomSheet, BottomSheetClose, BottomSheetScrollView } from "@workspace/native-core/components/BottomSheet";
import { announce } from "@workspace/native-core/hooks/use-announce";
import { useReduceMotion } from "@workspace/native-core/lib/use-reduce-motion";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Ellipse, Path } from "react-native-svg";
import { useNativeListCat, useNativeListIdeas, useNativeListSections } from "@/hooks/use-lists";
import type { ListsPageState } from "@/hooks/use-lists-page";
import { LIST_SECTION_FEATHER } from "@/lib/list-section-icons";
import { ListIdeaTile } from "./ListIdeaTile";

const HURRY_RATE = 6;
/** The cat's drawer, as a share of the screen. */
const SHEET_HEIGHT = 0.86;

/** The last of the rising moments `at` that `time` has reached, or -1. */
function reached(at: readonly number[], time: number) {
  "worklet";
  let [low, high] = [0, at.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((at[middle] ?? 0) <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Where `track` has its part at `time`; `interpolate` would walk through all its points for every channel. */
function poseAt(track: ListCatTrack, time: number) {
  "worklet";
  const { at } = track;
  const after = Math.min(reached(at, time) + 1, at.length - 1);
  const before = Math.max(after - 1, 0);
  const [from, until] = [at[before] ?? 0, at[after] ?? 0];
  const share = until > from ? Math.min(Math.max((time - from) / (until - from), 0), 1) : 1;
  const mix = (points: number[] | undefined, still: number) => (points ? (points[before] ?? still) + ((points[after] ?? still) - (points[before] ?? still)) * share : still);
  return { x: mix(track.x, 0), y: mix(track.y, 0), rotate: mix(track.rotate, 0), scale: mix(track.scale, 1), opacity: mix(track.opacity, 1) };
}

/** Plays `track` on the scene's clock, holding still outside its own part so that a frame redraws only what moves. */
function useTrack(clock: SharedValue<number>, track: ListCatTrack) {
  const from = track.at[0] ?? 0;
  const until = track.at.at(-1) ?? 0;
  const time = useDerivedValue(() => Math.min(Math.max(clock.get(), from), until));
  return useAnimatedStyle(() => {
    const { x, y, rotate, scale, opacity } = poseAt(track, time.get());
    return { opacity, transform: [{ translateX: x }, { translateY: y }, { rotate: `${rotate}deg` }, { scale }] };
  });
}

type Box = { left: number; top: number; width: number; height: number };

/** A part of the cat that the scene moves, turning on the middle of `box`. */
function CatPart({ clock, track, box, children, style }: { clock: SharedValue<number>; track: ListCatTrack | undefined; box: Box; children?: ReactNode; style?: ViewStyle }) {
  const moved = useTrack(clock, track ?? { at: [0] });
  return <Animated.View style={[{ position: "absolute" }, box, style, moved]}>{children}</Animated.View>;
}

/** One drawing of the cat's, placed by its `box` in the cat's own measure. */
function CatShape({ box, unit, from, children }: { box: Box; unit: number; from: { left: number; top: number }; children: ReactNode }) {
  const { left, top, width, height } = box;
  return (
    <Svg viewBox={`${left} ${top} ${width} ${height}`} width={width * unit} height={height * unit} style={{ position: "absolute", left: (left - from.left) * unit, top: (top - from.top) * unit }}>
      {children}
    </Svg>
  );
}

/** The cat on the table, in parts that the scene moves. Each joint is as wide as its limb, since Android would not draw one without a size. */
function Cat({ clock, room, tracks }: { clock: SharedValue<number>; room: ListCatRoom; tracks: Record<string, ListCatTrack> }) {
  const { theme } = useTheme();
  const { catFur, catEye } = theme.colors;
  const { box, body, eyes, eye, arm, tail } = LIST_CAT_DRAWING;
  const unit = room.cat.width / box.width;
  const round = (x: number, y: number, width: number, height = width): Box => ({ left: (x - width / 2) * unit, top: (y - height / 2) * unit, width: width * unit, height: height * unit });
  const fur = (size: number): ViewStyle => ({ backgroundColor: catFur, borderRadius: (size / 2) * unit });
  const half = arm.width / 2;
  const { lid, pupil, radius } = eye;
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: room.cat.left, top: room.table.top - box.height * unit, width: room.cat.width, height: box.height * unit }}>
      {arm.parts.reduceRight<ReactNode>(
        (hand, shape, index) => (
          <CatPart clock={clock} track={index ? tracks.arm : tracks.shoulder} box={index ? round(half - arm.joint, half, arm.width) : round(0, 0, arm.width)}>
            <CatShape box={shape} unit={unit} from={{ left: -half, top: -half }}>
              <Path d={shape.path} fill={catFur} />
            </CatShape>
            {hand}
          </CatPart>
        ),
        null,
      )}
      {tail.joints.reduceRight<ReactNode>(
        (tip, part, index) => (
          <CatPart
            clock={clock}
            track={tracks[part]}
            box={index ? round(tail.width / 2 + tail.joint, tail.width / 2, tail.width) : round(tail.x - box.left, tail.y - box.top, tail.width)}
          >
            <View style={[{ position: "absolute", left: 0, top: 0, width: (tail.joint + tail.width) * unit, height: tail.width * unit }, fur(tail.width)]} />
            {tip}
          </CatPart>
        ),
        null,
      )}
      <CatShape box={box} unit={unit} from={box}>
        <Path d={body} fill={catFur} />
      </CatShape>
      {eyes.map(({ x, y }) => (
        <View key={x} style={[{ position: "absolute", backgroundColor: catEye, borderRadius: radius * unit }, round(x - box.left, y - box.top, radius * 2)]}>
          <CatPart clock={clock} track={tracks.pupil} box={round(radius, radius, pupil.width, pupil.height)}>
            <Svg viewBox={`0 0 ${pupil.width} ${pupil.height}`} width="100%" height="100%">
              <Ellipse cx={pupil.width / 2} cy={pupil.height / 2} rx={pupil.width / 2} ry={pupil.height / 2} fill={catFur} />
            </Svg>
          </CatPart>
          <CatPart clock={clock} track={tracks.lid} box={round(radius, radius, radius * 2)}>
            <CatShape box={lid} unit={unit} from={{ left: -radius, top: -radius }}>
              <Path d={lid.path} fill={catFur} />
            </CatShape>
          </CatPart>
        </View>
      ))}
    </View>
  );
}

/** An idea on its way down to the table and, unless it is the pick, off it. */
function SceneTile({
  clock,
  track,
  style,
  kept,
  idea,
  sections,
}: {
  clock: SharedValue<number>;
  track: ListCatTrack;
  style: StyleProp<ViewStyle>;
  kept: boolean;
  idea: ListIdea;
  sections: readonly ListSection[];
}) {
  const pose = useTrack(clock, track);
  return (
    // Android turns and fades a picture of the tile; the pick grows, which would blur one.
    <Animated.View renderToHardwareTextureAndroid={!kept} style={[style, kept && { zIndex: 1 }, pose]}>
      <ListIdeaTile idea={idea} sections={sections} onPress={() => undefined} />
    </Animated.View>
  );
}

/** The table, the ideas and the cat going through them on one clock; `onSay` gets each thing it says, its verdict last. */
function CatScene({
  room,
  scale,
  deck,
  sections,
  decided,
  hurried,
  paused,
  onSay,
}: {
  room: ListCatRoom;
  scale: number;
  deck: readonly ListIdea[];
  sections: readonly ListSection[];
  decided: boolean;
  hurried: boolean;
  paused: boolean;
  onSay: (text: string) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const still = useReduceMotion();
  const [scene] = useState(() => listCatScene(room, deck.length));
  const { duration, captions } = scene;
  const clock = useSharedValue(0);

  const rate = hurried && !decided ? HURRY_RATE : 1;
  useEffect(() => {
    if (still) {
      clock.set(duration);
      return;
    }
    if (paused) {
      cancelAnimation(clock);
      return;
    }
    return afterPaint(() => {
      clock.set(withTiming(duration, { duration: (duration - clock.get()) / rate, easing: Easing.linear }));
    });
  }, [clock, duration, rate, still, paused]);
  useEffect(() => () => cancelAnimation(clock), [clock]);

  const saidAt = captions.map(({ at }) => at);
  const say = (index: number) => {
    const caption = captions[index];
    if (caption) onSay(caption.text);
  };
  useAnimatedReaction(
    () => reached(saidAt, clock.get()),
    (index, before) => {
      if (index !== before && index >= 0) scheduleOnRN(say, index);
    },
  );

  return (
    <View style={{ width: room.width * scale, height: room.height * scale }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={[styles.scene, { width: room.width, height: room.height, transform: [{ scale }] }]}>
        <View style={[styles.table, room.table]} />
        {room.legs.map((left) => (
          <View key={left} style={[styles.leg, { left, width: room.table.height, top: room.table.top + room.table.height }]} />
        ))}
        {deck.map((idea, index) => {
          const track = scene.tiles[index];
          const spot = { left: room.tile.left, width: room.tile.width, bottom: room.height - room.table.top };
          return track ? (
            <SceneTile
              key={idea.id}
              clock={clock}
              track={track}
              style={[styles.tile, spot]}
              kept={decided && index === deck.length - 1}
              idea={idea}
              sections={sections}
            />
          ) : null;
        })}
        <Cat clock={clock} room={room} tracks={scene.cat} />
      </View>
    </View>
  );
}

function RoomButton({ icon, label, primary = false, onPress }: { icon?: "rotate-ccw"; label: string; primary?: boolean; onPress: () => void }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const color = primary ? theme.colors.primaryForeground : theme.colors.foreground;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.button, primary && styles.primary, pressed && styles.pressed]} accessibilityRole="button">
      {icon ? <Feather name={icon} size={16} color={color} /> : null}
      <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** One choice in the cat's panel; greyed when it would leave the cat nothing. */
function Chip({ icon, label, count, showCount = false, chosen, onPress }: { icon?: keyof typeof Feather.glyphMap; label: string; count: number; showCount?: boolean; chosen: boolean; onPress: () => void }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const disabled = count === 0 && !chosen;
  const color = chosen ? theme.colors.background : theme.colors.foreground;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.chip, chosen && styles.chipChosen, disabled && styles.chipEmpty, pressed && !chosen && styles.pressed]}
      accessibilityRole="radio"
      accessibilityState={{ selected: chosen, disabled }}
      accessibilityLabel={`${label}, ${count}`}
    >
      {icon ? <Feather name={icon} size={15} color={color} /> : null}
      <Text style={[styles.chipLabel, { color }]} numberOfLines={1}>
        {label}
      </Text>
      {showCount ? <Text style={[styles.chipCount, { color }]}>{count}</Text> : null}
    </Pressable>
  );
}

const FOLD_MS = 460;
const PILL_HEIGHT = 48;
/** From the panel's foot up to the pill's: the buttons, the gap above them and the 12 the panel reaches below them. */
const PILL_RISE = 48 + 12 + 12;

/** One of the panel's corners, or its content, on its way from the pill (`x`, `y`) to its own place. */
function FoldLayer({ open, x, y, style, children }: { open: SharedValue<number>; x: number; y: number; style: StyleProp<ViewStyle>; children: ReactNode }) {
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - open.get()) * x }, { translateY: (1 - open.get()) * y }] }));
  return <Animated.View style={[style, moved]}>{children}</Animated.View>;
}

/** Unfolds from the pill by moving a rounded clip for each corner, since growing the panel itself would lay it out again every frame. */
function Fold({ open, pill, children }: { open: SharedValue<number>; pill: number; children: ReactNode }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const side = (width - pill) / 2;
  const top = height - PILL_HEIGHT - PILL_RISE;
  const moves = [[side, top], [-2 * side, 0], [0, PILL_HEIGHT - height], [2 * side, 0], [-side, PILL_RISE]] as const;
  return (
    <View style={styles.fold} onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}>
      {moves.reduceRight<ReactNode>(
        (inside, [x, y], index) => (
          <FoldLayer open={open} x={x} y={y} style={index < moves.length - 1 ? styles.foldClip : styles.foldContent}>
            {inside}
          </FoldLayer>
        ),
        children,
      )}
    </View>
  );
}

/** Out of a screen reader's reach on both systems. */
const hiddenWhen = (hidden: boolean) => ({ accessibilityElementsHidden: hidden, importantForAccessibility: hidden ? "no-hide-descendants" : "auto" }) as const;

/** What the cat picks from: a pill naming it, which unfolds into a panel to choose a stage and a section. */
function CatChoices({ cat, open, unfolded, foot, onOpenChange, onPick }: {
  cat: ReturnType<typeof useNativeListCat>;
  open: boolean;
  unfolded: SharedValue<number>;
  foot: number;
  onOpenChange: (open: boolean) => void;
  onPick: (wish: ListCatWish) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const window = useWindowDimensions();
  const [wanted, setWanted] = useState(cat.wish);
  const [pill, setPill] = useState(0);
  const wish = open ? wanted : cat.wish;
  const { stages, kinds, total } = cat.choices(wish);
  const kind = kinds.find((choice) => choice.kind === wish.kind) ?? kinds[0];
  const icon = (section: ListSection | null) => (section ? LIST_SECTION_FEATHER[listSectionIcon(section)] : "layers");

  // Solid from the first moments of unfolding to the last of folding up, when it has the pill's shape.
  const panel = useAnimatedStyle(() => ({ opacity: interpolate(unfolded.get(), [0, 0.06], [0, 1], Extrapolation.CLAMP) }));
  const content = useAnimatedStyle(() => ({ opacity: interpolate(unfolded.get(), [0.3, 0.95], [0, 1], Extrapolation.CLAMP) }));

  const close = (pick: boolean) => {
    onOpenChange(false);
    if (pick && total > 0) onPick(wish);
  };
  const leave = () => close(wish.kind !== cat.wish.kind || wish.stage !== cat.wish.stage);
  const back = useEffectEvent(() => {
    leave();
    return true;
  });
  // Registered when it opens, so it answers before the drawer's own.
  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", back);
    return () => subscription.remove();
  }, [open]);

  return (
    <>
      <View style={[styles.pillRow, { bottom: foot - 12 + PILL_RISE }]} pointerEvents="box-none" {...hiddenWhen(open)}>
        <Pressable
          onPress={() => {
            setWanted(cat.wish);
            onOpenChange(true);
          }}
          onLayout={({ nativeEvent: { layout } }) => setPill(layout.width)}
          style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`The cat picks from: ${kind?.label}, ${wish.stage ? LIST_STAGE_LABELS[wish.stage] : "any status"}`}
        >
          <Feather name={icon(kind?.section ?? null)} size={16} color={theme.colors.foreground} />
          <Text style={[styles.buttonLabel, styles.pillLabel]} numberOfLines={1}>
            {kind?.label}
          </Text>
          <View style={styles.dot} />
          <Text style={[styles.buttonLabel, { color: theme.colors.foreground }]}>{wish.stage ? LIST_STAGE_LABELS[wish.stage] : "Any status"}</Text>
          <Feather name="chevron-down" size={16} color={theme.colors.foreground} />
        </Pressable>
      </View>
      {open ? <Pressable style={StyleSheet.absoluteFill} onPress={leave} {...hiddenWhen(true)} /> : null}
      <Animated.View
        style={[styles.panel, { bottom: foot - 12 }, panel]}
        pointerEvents={open ? "box-none" : "none"}
        accessibilityViewIsModal={open}
        {...hiddenWhen(!open)}
        onAccessibilityEscape={leave}
      >
        <Fold open={unfolded} pill={pill}>
          <Animated.View style={content}>
            <BottomSheetScrollView style={[styles.choicesScroll, { maxHeight: window.height * SHEET_HEIGHT - 190 }]} contentContainerStyle={styles.choices}>
              <Text style={styles.choicesTitle} accessibilityRole="header">Status</Text>
              <View style={styles.chips} accessibilityRole="radiogroup">
                {stages.map(({ stage, label, count }) => (
                  <Chip key={label} label={label} count={count} showCount chosen={stage === wish.stage} onPress={() => setWanted({ ...wish, stage })} />
                ))}
              </View>
              <Text style={[styles.choicesTitle, styles.choicesNext]} accessibilityRole="header">Kind</Text>
              <View style={styles.chips} accessibilityRole="radiogroup">
                {kinds.map(({ kind: id, label, section, count }) => (
                  <Chip key={id ?? "all"} icon={icon(section)} label={label} count={count} chosen={id === wish.kind} onPress={() => setWanted({ ...wish, kind: id })} />
                ))}
              </View>
            </BottomSheetScrollView>
            <View style={styles.pick}>
              <RoomButton primary label={total === 1 ? "Pick the only one" : `Pick from ${total}`} onPress={() => close(true)} />
            </View>
          </Animated.View>
        </Fold>
      </Animated.View>
    </>
  );
}

/** The cat picks: it pushes ideas off the table until one may stay, which can then move on a stage or be opened. */
function CatRoom({ section, onOpen, onClose }: { section: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const { sections } = useNativeListSections();
  const cat = useNativeListCat(useNativeListIdeas(), section, sections);
  const [said, setSaid] = useState<string>(LIST_CAT_GREETING);
  const [hurried, setHurried] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const unfolded = useSharedValue(0);
  useEffect(() => {
    unfolded.set(withTiming(choosing ? 1 : 0, { duration: FOLD_MS, easing: Easing.bezier(0.16, 1, 0.3, 1) }));
  }, [choosing, unfolded]);
  // A scrim would stop short of the drawer's handle.
  const faded = useAnimatedStyle(() => ({ opacity: 1 - unfolded.get() * 0.7 }));
  const [space, setSpace] = useState<{ width: number; height: number } | null>(null);
  const fit = space ? listCatRoom(space.width, space.height) : null;
  const decided = said === LIST_CAT_VERDICT;
  const verdict = decided && cat.title ? `${said} ${cat.title}` : said;
  useEffect(() => announce(verdict), [verdict]);
  const ask = (wish: ListCatWish) => {
    setSaid(LIST_CAT_GREETING);
    setHurried(false);
    cat.ask(wish);
  };

  const foot = Math.max(insets.bottom, 16) + 8;

  return (
    <>
      <Animated.View style={[styles.room, { paddingBottom: foot }, faded]} {...hiddenWhen(choosing)}>
        <View style={styles.header}>
          <Text style={styles.said} accessibilityRole="header" accessibilityLiveRegion="polite" accessibilityLabel={verdict}>
            {said}
          </Text>
          <BottomSheetClose accessibilityLabel="Send the cat back to sleep" />
        </View>
        <View style={styles.space} onLayout={({ nativeEvent: { layout } }) => setSpace({ width: layout.width, height: layout.height })}>
          {fit ? (
            <CatScene
              key={`${cat.round}:${fit.room.width}`}
              room={fit.room}
              scale={fit.scale}
              deck={cat.deck}
              sections={sections}
              decided={decided}
              hurried={hurried}
              paused={choosing}
              onSay={setSaid}
            />
          ) : null}
        </View>
        <View style={styles.actions}>
          {decided ? (
            <RoomButton icon="rotate-ccw" label="Ask again" onPress={() => ask(cat.wish)} />
          ) : (
            <RoomButton label="Hurry up" onPress={() => setHurried(true)} />
          )}
          {decided && cat.move ? (
            <RoomButton
              primary
              label={cat.move.label}
              onPress={() => {
                onClose();
                cat.take(onOpen);
              }}
            />
          ) : null}
        </View>
      </Animated.View>
      <CatChoices cat={cat} open={choosing} unfolded={unfolded} foot={foot} onOpenChange={setChoosing} onPick={ask} />
    </>
  );
}

/** The drawer the cat works in, each waking a fresh deal from the section the board shows. */
export function ListCatSheet({ cat, section, onOpen, onClose }: { cat: ListsPageState["cat"]; section: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const { theme } = useTheme();
  return (
    <BottomSheet visible={cat.awake} onDismiss={onClose} presentKey={cat.count} snapPoints={[SHEET_HEIGHT]} backgroundColor={theme.colors.catWall}>
      <CatRoom key={cat.count} section={section} onOpen={onOpen} onClose={onClose} />
    </BottomSheet>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    pressed: {
      opacity: 0.7,
    },
    room: {
      flex: 1,
      gap: theme.spacing["5"],
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
    },
    space: {
      flex: 1,
      minHeight: 0,
      alignItems: "center",
      justifyContent: "center",
      marginHorizontal: theme.spacing["4"],
      // Keeps the row above the buttons free for the pill, which is drawn over the room.
      marginBottom: PILL_HEIGHT + 12,
    },
    scene: {
      transformOrigin: "top left",
    },
    table: {
      position: "absolute",
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.catTable,
    },
    leg: {
      position: "absolute",
      bottom: 0,
      backgroundColor: theme.colors.catTableLeg,
    },
    tile: {
      position: "absolute",
      transformOrigin: "62% 100%",
      margin: -3,
      borderWidth: 3,
      borderRadius: theme.borderRadius["2xl"] + 3,
      borderColor: theme.colors.catWall,
      backgroundColor: theme.colors.catWall,
    },
    actions: {
      minHeight: 48,
      flexDirection: "row",
      justifyContent: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
    },
    button: {
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["5"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: `${theme.colors.foreground}26`,
    },
    primary: {
      backgroundColor: theme.colors.primaryBase,
    },
    pillRow: {
      position: "absolute",
      left: theme.spacing["4"],
      right: theme.spacing["4"],
      alignItems: "center",
    },
    pill: {
      maxWidth: "100%",
      height: PILL_HEIGHT,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: `${theme.colors.foreground}26`,
    },
    dot: {
      width: 4,
      height: 4,
      borderRadius: 2,
      opacity: 0.6,
      backgroundColor: theme.colors.foreground,
    },
    panel: {
      position: "absolute",
      left: 12,
      right: 12,
      alignItems: "center",
    },
    fold: {
      width: "100%",
      maxWidth: 560,
    },
    foldClip: {
      overflow: "hidden",
      borderRadius: 28,
    },
    foldContent: {
      backgroundColor: theme.colors.popover,
    },
    choicesScroll: {
      flex: 0,
    },
    choices: {
      paddingHorizontal: theme.spacing["4"],
      paddingTop: 18,
    },
    chips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    chip: {
      minHeight: 44,
      maxWidth: "100%",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 13,
      borderRadius: 14,
      backgroundColor: theme.colors.muted,
    },
    chipChosen: {
      backgroundColor: theme.colors.foreground,
    },
    chipEmpty: {
      opacity: 0.4,
    },
    pick: {
      paddingHorizontal: theme.spacing["4"],
      paddingTop: 18,
      paddingBottom: 12,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    said: {
      flex: 1,
      fontSize: 24,
      lineHeight: 30,
      fontWeight: "700",
      color: theme.colors.foreground,
    },
    buttonLabel: {
      fontSize: 15,
      lineHeight: 20,
      fontWeight: "600",
    },
    pillLabel: {
      flexShrink: 1,
      color: theme.colors.foreground,
    },
    choicesTitle: {
      marginHorizontal: 4,
      marginBottom: 8,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "600",
      color: theme.colors.mutedForeground,
    },
    choicesNext: {
      marginTop: 18,
    },
    chipLabel: {
      flexShrink: 1,
      fontSize: 14.5,
      lineHeight: 20,
      fontWeight: "600",
    },
    chipCount: {
      minWidth: 17,
      textAlign: "center",
      fontSize: 12.5,
      lineHeight: 20,
      fontWeight: "500",
      fontVariant: ["tabular-nums"],
      opacity: 0.75,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
