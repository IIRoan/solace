import React, { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { Feather } from "@expo/vector-icons";
import {
  LIST_STAGE_LABELS,
  listDetailTabLabel,
  listSectionIcon,
  type ListDetailTab,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { mixWithSheet, resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { LIST_SECTION_FEATHER } from "@/lib/list-section-icons";

/** Keeps the chosen pill of a sideways row in view, so a stage swiped to off-screen scrolls into sight. */
function useScrollIntoView<T>(index: number) {
  const row = useRef<FlatList<T>>(null);
  useEffect(() => {
    if (index >= 0) row.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
  }, [index]);
  return row;
}

/** An open idea's tabs: text that sits on a muted pill when chosen. */
export function ListDetailTabs({
  kind,
  tabs,
  value,
  onChange,
}: {
  kind: string;
  tabs: readonly ListDetailTab[];
  value: ListDetailTab;
  onChange: (tab: ListDetailTab) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const selected = tab === value;
        const label = listDetailTabLabel(kind, tab);
        return (
          <Pressable
            key={tab}
            onPress={() => onChange(tab)}
            style={({ pressed }) => [styles.tab, selected && styles.tabSelected, pressed && !selected && styles.pressed]}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
          >
            <Text style={[styles.label, selected && styles.labelSelected]} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

type KindChoice = { kind: string | null; label: string; icon: keyof typeof Feather.glyphMap; tint: { bg: string; fg: string } };

function StageCell({
  index,
  stage,
  count,
  selected,
  progress,
  onPress,
  styles,
}: {
  index: number;
  stage: ListStage;
  count: number;
  selected: boolean;
  progress: SharedValue<number>;
  onPress: () => void;
  styles: ControlStyles;
}) {
  // The label is drawn twice, plain and on the pill, and crossfades as the pill passes under it.
  const onPill = useAnimatedStyle(() => ({ opacity: Math.max(1 - Math.abs(progress.value - index), 0) }));
  const plain = useAnimatedStyle(() => ({ opacity: Math.min(Math.abs(progress.value - index), 1) }));
  const label = LIST_STAGE_LABELS[stage];
  return (
    <Pressable
      onPress={onPress}
      hitSlop={{ top: 2, bottom: 2 }}
      style={({ pressed }) => [styles.stage, pressed && !selected && styles.pressed]}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={`${label}, ${count}`}
    >
      <Animated.View style={[styles.stageText, plain]}>
        <Text style={styles.stageLabel} numberOfLines={1}>
          {label}
        </Text>
        <Text style={styles.stageCount}>{count}</Text>
      </Animated.View>
      <Animated.View style={[styles.stageText, styles.stageOnPill, onPill]}>
        <Text style={[styles.stageLabel, styles.onPill]} numberOfLines={1}>
          {label}
        </Text>
        <Text style={[styles.stageCount, styles.onPill, styles.countOnPill]}>{count}</Text>
      </Animated.View>
    </Pressable>
  );
}

/** Every stage in one row with its count, a dark pill gliding under the one shown as the pages are swiped. */
export function ListStageSwitch({
  value,
  onChange,
  stages,
  counts,
  progress,
}: {
  value: ListStage;
  onChange: (stage: ListStage) => void;
  stages: readonly ListStage[];
  counts: Record<ListStage, number>;
  progress: SharedValue<number>;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [width, setWidth] = useState(0);
  const gap = theme.spacing["1"];
  const cell = stages.length > 0 ? (width - gap * (stages.length - 1)) / stages.length : 0;
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * (cell + gap) }] }));
  return (
    <View style={styles.stages} accessibilityRole="tablist" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 ? <Animated.View style={[styles.pill, { width: cell }, pill]} /> : null}
      {stages.map((stage, index) => (
        <StageCell
          key={stage}
          index={index}
          stage={stage}
          count={counts[stage]}
          selected={stage === value}
          progress={progress}
          onPress={() => {
            if (stage !== value) onChange(stage);
          }}
          styles={styles}
        />
      ))}
    </View>
  );
}

/** All is solid once chosen and muted otherwise; a section is half its colour, and full with an outline once chosen. */
function chipLook(kind: string | null, tint: KindChoice["tint"], selected: boolean, theme: ThemeTokens) {
  if (kind === null) {
    return selected
      ? { bg: tint.bg, border: "transparent", color: tint.fg }
      : { bg: theme.colors.muted, border: "transparent", color: theme.colors.foreground };
  }
  return { bg: selected ? tint.bg : mixWithSheet(tint.bg, 0.5, theme), border: selected ? tint.fg : "transparent", color: tint.fg };
}

/** Section filter as one sideways row: each section softly in its colour, the chosen one full with a tick, All solid while nothing is chosen. */
export function ListKindChips({
  value,
  onChange,
  sections,
  allLabel,
}: {
  value: string | null;
  onChange: (kind: string | null) => void;
  sections: readonly ListSection[];
  allLabel?: string;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const choices: KindChoice[] = [
    ...(allLabel ? [{ kind: null, label: allLabel, icon: "layers" as const, tint: { bg: theme.colors.foreground, fg: theme.colors.card } }] : []),
    ...sections.map((section) => ({
      kind: section.id,
      label: section.label,
      icon: LIST_SECTION_FEATHER[listSectionIcon(section)],
      tint: resolveEventBlockColor(section.color, theme),
    })),
  ];
  const row = useScrollIntoView<KindChoice>(choices.findIndex((choice) => choice.kind === value));
  return (
    <FlatList
      ref={row}
      data={choices}
      keyExtractor={(choice) => choice.kind ?? "all"}
      extraData={value}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled"
      onScrollToIndexFailed={() => undefined}
      renderItem={({ item: { kind, label, icon, tint } }) => {
        const selected = kind === value;
        const look = chipLook(kind, tint, selected, theme);
        return (
          <Pressable
            onPress={() => onChange(kind)}
            hitSlop={{ top: 4, bottom: 4 }}
            style={({ pressed }) => [
              styles.chip,
              { backgroundColor: look.bg, borderColor: look.border },
              pressed && !selected && styles.pressed,
            ]}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
          >
            <Feather name={selected && kind !== null ? "check" : icon} size={13} color={look.color} />
            <Text style={[styles.chipLabel, { color: look.color }]}>{label}</Text>
          </Pressable>
        );
      }}
    />
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    row: {
      gap: theme.spacing["1"],
      paddingHorizontal: theme.spacing["4"],
    },
    stages: {
      flexDirection: "row",
      gap: theme.spacing["1"],
      marginHorizontal: theme.spacing["4"],
    },
    pill: {
      position: "absolute",
      top: 0,
      left: 0,
      height: 40,
      borderRadius: 12,
      backgroundColor: theme.colors.foreground,
    },
    stage: {
      flex: 1,
      minWidth: 0,
      height: 40,
      justifyContent: "center",
    },
    stageText: {
      flexDirection: "row",
      alignItems: "baseline",
      justifyContent: "center",
      gap: 3,
    },
    stageOnPill: {
      position: "absolute",
      left: 0,
      right: 0,
    },
    pressed: {
      opacity: 0.6,
    },
    tabs: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing["1"],
    },
    tab: {
      minHeight: 44,
      justifyContent: "center",
      paddingHorizontal: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
    },
    tabSelected: {
      backgroundColor: theme.colors.muted,
    },
    chip: {
      height: 36,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      borderRadius: 12,
      borderWidth: 1.5,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    label: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "500",
      color: theme.colors.mutedForeground,
    },
    labelSelected: {
      color: theme.colors.foreground,
      fontWeight: "600",
    },
    stageLabel: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: "600",
      letterSpacing: -0.1,
      color: theme.colors.foreground,
    },
    stageCount: {
      fontSize: 11.5,
      lineHeight: 16,
      fontVariant: ["tabular-nums"],
      color: theme.colors.mutedForeground,
    },
    onPill: {
      color: theme.colors.card,
    },
    countOnPill: {
      opacity: 0.7,
    },
    chipLabel: {
      fontSize: 14,
      lineHeight: 19,
      fontWeight: "600",
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}

type ControlStyles = ReturnType<typeof createStyles>;
