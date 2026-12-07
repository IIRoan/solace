import React, { useMemo } from "react";
import { Image, Pressable, StyleSheet, Text, View, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  listCountsEpisodes,
  listLinkHost,
  listSectionOf,
  listSourceSummary,
  type ListIdea,
  type ListItemContent,
  type ListSection,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { resolveEventBlockColor, type ResolvedEventColor } from "../../lib/calendar-color-utils";

export const LIST_UNAVAILABLE_MESSAGE = "This idea can't be opened on this device.";

/** A scrapbook tile: what the idea is at a glance, tinted by its section. */
export function ListIdeaTile({
  idea,
  sections,
  onPress,
  onStep,
}: {
  idea: ListIdea;
  sections: readonly ListSection[];
  onPress: () => void;
  onStep?: () => void;
}) {
  const { theme } = useTheme();
  const content = idea.content;
  const section = content ? listSectionOf(sections, content.kind) : null;
  const color = section?.color ?? null;
  const styles = useMemo(
    () => createStyles(theme, color ? resolveEventBlockColor(color, theme) : null),
    [theme, color],
  );

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={content && section ? `${content.title}, ${section.label}` : LIST_UNAVAILABLE_MESSAGE}
    >
      {content && section ? <TileBody content={content} label={section.label} styles={styles} onStep={onStep} /> : (
        <Text style={styles.unavailable}>{LIST_UNAVAILABLE_MESSAGE}</Text>
      )}
    </Pressable>
  );
}

/** A show's episodes; one in progress can be moved on an episode from its tile. */
function TileProgress({ content, onStep, styles }: { content: ListItemContent; onStep?: () => void; styles: TileStyles }) {
  const progress = content.progress;
  const step = content.stage === "doing" ? onStep : undefined;
  if (!listCountsEpisodes(content) || (!progress?.total && !step)) return null;
  const current = progress?.current ?? 0;
  const total = progress?.total;
  return (
    <View style={styles.progressRow}>
      {total ? (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${Math.min(100, (current / total) * 100)}%` }]} />
        </View>
      ) : null}
      <Text style={[styles.progressText, !total && styles.progressAlone]}>{total ? `${current}/${total}` : `${current} watched`}</Text>
      {step ? (
        <Pressable
          onPress={step}
          disabled={total !== undefined && current >= total}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`One more episode of ${content.title}`}
          style={({ pressed }) => [styles.step, pressed && styles.pressed]}
        >
          <Feather name="plus" size={14} style={styles.stepIcon} />
        </Pressable>
      ) : null}
    </View>
  );
}

function TileRating({ rating, styles }: { rating: number; styles: TileStyles }) {
  const { theme } = useTheme();
  return (
    <View style={styles.stars} accessibilityLabel={`Rated ${rating} of 5`}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Feather
          key={star}
          name="star"
          size={12}
          color={star <= rating ? theme.colors.primaryBase : theme.colors.mutedForeground}
        />
      ))}
    </View>
  );
}

/** The short lines under a tile's title: its source, a date's cost, its links, a recipe's site. */
function tileMeta(content: ListItemContent): string[] {
  const host = content.source ? listLinkHost(content.source.url) : null;
  const lines = [
    listSourceSummary(content),
    content.kind === "date" ? content.cost : undefined,
    content.links.map((link) => link.label).join(" · "),
    content.kind === "cook" ? host : null,
  ];
  return [...new Set(lines.filter((line): line is string => Boolean(line)))];
}

function TileBody({
  content,
  label,
  styles,
  onStep,
}: {
  content: ListItemContent;
  label: string;
  styles: TileStyles;
  onStep?: () => void;
}) {
  const round = content.kind === "cook";
  return (
    <>
      {content.image && !round ? (
        <Image source={{ uri: content.image }} style={styles.poster} accessibilityIgnoresInvertColors />
      ) : null}
      <View style={styles.body}>
        <Text style={styles.kind}>{label}</Text>
        <View style={styles.titleRow}>
          {content.image && round ? (
            <Image source={{ uri: content.image }} style={styles.round} accessibilityIgnoresInvertColors />
          ) : null}
          <Text style={styles.title} numberOfLines={3}>
            {content.title}
          </Text>
        </View>
        {tileMeta(content).map((line) => (
          <Text key={line} style={styles.meta} numberOfLines={2}>
            {line}
          </Text>
        ))}
        <TileProgress content={content} onStep={onStep} styles={styles} />
        {content.stage === "done" && content.rating ? <TileRating rating={content.rating} styles={styles} /> : null}
      </View>
    </>
  );
}

type TileStyles = ReturnType<typeof createStyles>;

function createStyles(theme: ThemeTokens, colors: ResolvedEventColor | null) {
  const ink = colors?.fg ?? theme.colors.foreground;
  const soft = colors?.time ?? theme.colors.mutedForeground;
  const view = {
    tile: {
      borderRadius: theme.borderRadius["2xl"],
      backgroundColor: colors?.bg ?? theme.colors.muted,
      overflow: "hidden",
    },
    pressed: {
      opacity: 0.7,
    },
    body: {
      padding: theme.spacing["3"],
      gap: theme.spacing["1"],
    },
    titleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
    },
    progressRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      marginTop: 2,
    },
    step: {
      width: 28,
      height: 28,
      borderRadius: theme.borderRadius.full,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.background,
    },
    progressTrack: {
      flex: 1,
      height: 4,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.background,
      overflow: "hidden",
    },
    progressFill: {
      height: "100%",
      backgroundColor: ink,
    },
    stars: {
      flexDirection: "row",
      gap: 2,
      marginTop: 2,
    },
  } satisfies Record<string, ViewStyle>;

  const image = {
    poster: {
      width: "100%",
      height: 120,
    },
    round: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.full,
    },
  } satisfies Record<string, ImageStyle>;

  const text = {
    kind: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "600",
      color: soft,
    },
    title: {
      flex: 1,
      fontSize: 15,
      lineHeight: 20,
      fontWeight: "600",
      color: ink,
    },
    meta: {
      fontSize: 12,
      lineHeight: 16,
      color: soft,
    },
    progressText: {
      fontSize: 12,
      lineHeight: 16,
      fontVariant: ["tabular-nums"],
      color: soft,
    },
    progressAlone: {
      flex: 1,
    },
    stepIcon: {
      color: ink,
    },
    unavailable: {
      padding: theme.spacing["3"],
      fontSize: 13,
      lineHeight: 18,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(image), ...StyleSheet.create(text) };
}
