import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  LIST_DETAIL_TAB_LABELS,
  LIST_STAGES,
  listSectionIcon,
  type ListDetailTab,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { LIST_SECTION_FEATHER } from "../../lib/list-section-icons";

/** The board's stage tabs and an open idea's stage switch. */
export function ListStageSwitch({
  value,
  onChange,
  labels,
  counts,
  stages = LIST_STAGES,
}: {
  value: ListStage;
  onChange: (stage: ListStage) => void;
  labels: Record<ListStage, string>;
  counts?: Record<ListStage, number>;
  stages?: readonly ListStage[];
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {stages.map((stage) => {
        const selected = stage === value;
        const count = counts?.[stage];
        return (
          <Pressable
            key={stage}
            onPress={() => {
              if (!selected) onChange(stage);
            }}
            style={({ pressed }) => [
              styles.segment,
              selected && styles.segmentSelected,
              pressed && !selected && styles.pressed,
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={count === undefined ? labels[stage] : `${labels[stage]}, ${count}`}
          >
            <Text style={[styles.label, selected && styles.labelSelected]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {labels[stage]}
              {count === undefined ? null : <Text style={styles.count}> {count}</Text>}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** An open idea's tabs: text that sits on a muted pill when chosen. */
export function ListDetailTabs({
  tabs,
  value,
  onChange,
}: {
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
        return (
          <Pressable
            key={tab}
            onPress={() => onChange(tab)}
            style={({ pressed }) => [styles.tab, selected && styles.tabSelected, pressed && !selected && styles.pressed]}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={LIST_DETAIL_TAB_LABELS[tab]}
          >
            <Text style={[styles.label, selected && styles.labelSelected]} numberOfLines={1}>
              {LIST_DETAIL_TAB_LABELS[tab]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Section filter, each chip with its section's icon; `allLabel` adds the unfiltered choice first. */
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
  const choices: { kind: string | null; label: string; icon: keyof typeof Feather.glyphMap }[] = [
    ...(allLabel ? [{ kind: null, label: allLabel, icon: "layers" as const }] : []),
    ...sections.map((section) => ({ kind: section.id, label: section.label, icon: LIST_SECTION_FEATHER[listSectionIcon(section)] })),
  ];
  return (
    <View style={styles.chips}>
      {choices.map(({ kind, label, icon }) => {
        const selected = kind === value;
        return (
          <Pressable
            key={kind ?? "all"}
            onPress={() => onChange(kind)}
            style={({ pressed }) => [
              styles.chip,
              selected && styles.chipSelected,
              pressed && !selected && styles.pressed,
            ]}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={label}
          >
            <Feather name={icon} size={15} style={[styles.chipLabel, selected && styles.chipLabelSelected]} />
            <Text style={[styles.chipLabel, selected && styles.chipLabelSelected]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    track: {
      flexDirection: "row",
      padding: 3,
      gap: theme.spacing["1"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    segment: {
      flex: 1,
      minWidth: 0,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.full,
      paddingHorizontal: theme.spacing["1"],
    },
    segmentSelected: {
      backgroundColor: theme.colors.background,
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
    chips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing["1"],
    },
    chip: {
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: theme.spacing["4"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    chipSelected: {
      backgroundColor: theme.colors.foreground,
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
    count: {
      color: theme.colors.mutedForeground,
      fontWeight: "400",
    },
    chipLabel: {
      fontSize: 14,
      lineHeight: 19,
      fontWeight: "500",
      color: theme.colors.foreground,
    },
    chipLabelSelected: {
      color: theme.colors.background,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
