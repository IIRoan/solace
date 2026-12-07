import React, { useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  LIST_STAGE_LABELS,
  groupListIdeas,
  groupListSearchResults,
  isListLink,
  listLinkHost,
  listOrderAt,
  listSearchResultSummary,
  listSectionIcon,
  listSectionOf,
  stepListProgress,
  withListMove,
  withListPlace,
  type ListIdea,
  type ListMove,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetScroll,
  SheetSearchField,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  useNativeAddListIdea,
  useNativeListIdeas,
  useNativeListSearch,
  useNativeListSections,
} from "../../hooks/use-lists";
import { resolveEventBlockColor } from "../../lib/calendar-color-utils";
import { LIST_SECTION_FEATHER } from "../../lib/list-section-icons";
import { listIdeaPage, splitMosaic } from "../../lib/lists-sheet";
import { ListKindChips, ListStageSwitch } from "./ListControls";
import { DraggableIdeaTile, ListDragLayer, useListDrag } from "./ListsDrag";

/** The typed text as an idea of the user's own, right under the field so the keyboard never covers it; its chip picks the section. */
function OwnIdeaBar({
  value,
  kind,
  sections,
  onAdd,
}: {
  value: string;
  kind: string | null;
  sections: readonly ListSection[];
  onAdd: (sectionId: string) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  // Starts on the section in view until the user picks another.
  const target = listSectionOf(sections, chosen ?? kind ?? "date");
  const block = resolveEventBlockColor(target.color, theme);
  return (
    <>
      <View style={styles.ownBar}>
        <Pressable
          onPress={() => onAdd(target.id)}
          style={({ pressed }) => [styles.ownAdd, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Add “${value}” to ${target.label}`}
        >
          <View style={styles.ownIcon}>
            <Feather name="plus" size={16} color={theme.colors.mutedForeground} />
          </View>
          <Text style={styles.ownText}>Add</Text>
          <Text style={[styles.ownText, styles.ownTitle]} numberOfLines={1}>
            “{value}”
          </Text>
          <Text style={styles.ownText}>to</Text>
        </Pressable>
        <Pressable
          onPress={() => setPicking(!picking)}
          style={({ pressed }) => [styles.ownChip, { backgroundColor: block.bg }, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Section: ${target.label}`}
          accessibilityState={{ expanded: picking }}
        >
          <Feather name={LIST_SECTION_FEATHER[listSectionIcon(target)]} size={14} color={block.fg} />
          <Text style={[styles.ownChipLabel, { color: block.fg }]} numberOfLines={1}>
            {target.label}
          </Text>
          <Feather name={picking ? "chevron-up" : "chevron-down"} size={14} color={block.fg} />
        </Pressable>
      </View>
      {picking ? (
        <ListKindChips
          value={target.id}
          onChange={(next) => {
            setChosen(next);
            setPicking(false);
          }}
          sections={sections}
        />
      ) : null}
    </>
  );
}

/** What typing in the add field shows in place of the board: matching titles, or the link. */
function ListsSearchResults({
  add,
  text,
  kind,
  sections,
  onDone,
}: {
  add: ReturnType<typeof useNativeAddListIdea>;
  text: string;
  kind: string | null;
  sections: readonly ListSection[];
  onDone: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { results, loading, message } = useNativeListSearch(text);
  const value = text.trim();
  const groups = groupListSearchResults(results);

  if (isListLink(value)) {
    return (
      <SheetSection>
        <SheetGroup>
          <SheetItem
            icon="link"
            label="Add this link"
            detail={listLinkHost(value) ?? value}
            onPress={() => {
              add.addLink(value, kind ?? "date");
              onDone();
            }}
          />
        </SheetGroup>
      </SheetSection>
    );
  }

  return (
    <>
      {groups.map((group) => (
        <SheetSection key={group.kind} title={listSectionOf(sections, group.kind).label}>
          <SheetGroup>
            {group.results.map((result) => (
              <SheetItem
                key={result.url}
                leading={
                  result.image ? (
                    <Image source={{ uri: result.image }} style={styles.thumb} accessibilityIgnoresInvertColors />
                  ) : (
                    <View style={[styles.thumb, styles.thumbEmpty]} />
                  )
                }
                label={result.title}
                detail={listSearchResultSummary(result)}
                accessibilityLabel={`Add ${result.title}, ${listSearchResultSummary(result)}`}
                onPress={() => {
                  add.addResult(result);
                  onDone();
                }}
              />
            ))}
          </SheetGroup>
        </SheetSection>
      ))}
      {loading ? (
        <View style={styles.status}>
          <ActivityIndicator size="small" color={theme.colors.mutedForeground} />
          <Text style={styles.meta}>Searching…</Text>
        </View>
      ) : null}
      {message ? <Text style={[styles.meta, styles.status]}>{message}</Text> : null}
    </>
  );
}

/** The add field, with the bar for the typed text and what is being added under it. */
function ListsAddField({
  text,
  onText,
  kind,
  sections,
  add,
  onDone,
}: {
  text: string;
  onText: (text: string) => void;
  kind: string | null;
  sections: readonly ListSection[];
  add: ReturnType<typeof useNativeAddListIdea>;
  onDone: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const value = text.trim();
  return (
    <SheetSection>
      <SheetSearchField
        value={text}
        onChangeText={onText}
        placeholder="Search or paste a link"
        accessibilityLabel="Search or paste a link to add an idea"
      />
      {value && !isListLink(value) ? (
        <OwnIdeaBar
          value={value}
          kind={kind}
          sections={sections}
          onAdd={(sectionId) => {
            add.addTitle(value, sectionId);
            onDone();
          }}
        />
      ) : null}
      {add.adding ? (
        <View style={styles.status} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={theme.colors.mutedForeground} />
          <Text style={styles.meta}>{isListLink(add.adding) ? "Reading the link…" : `Adding ${add.adding}…`}</Text>
        </View>
      ) : null}
    </SheetSection>
  );
}

/** The board: the add field, stage tabs, a kind filter and a two-column mosaic of the stage's ideas; typing swaps the board for results. */
export function ListsBoardPage() {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { push } = useSheetPageNavigator();
  const lists = useNativeListIdeas();
  const { ideas } = lists;
  const add = useNativeAddListIdea(lists);
  const [stage, setStage] = useState<ListStage>("idea");
  const [chosenKind, setKind] = useState<string | null>(null);
  const { sections } = useNativeListSections();
  // A section removed here or by the other account falls back to every idea.
  const kind = sections.some((section) => section.id === chosenKind) ? chosenKind : null;
  const [text, setText] = useState("");
  const [move, setMove] = useState<ListMove | null>(null);
  const done = () => {
    setText("");
    setStage("idea");
  };

  const groups = groupListIdeas(withListMove(ideas.data ?? [], move), kind, sections);
  const moveTo = (idea: ListIdea, target: ListStage, index: number) => {
    if (!idea.content) return;
    const at = new Date();
    const others = groups[target].filter((other) => other.id !== idea.id);
    const place = { id: idea.id, stage: target, order: listOrderAt(others, index, at.getTime()), at: at.toISOString() };
    setMove(place);
    lists.update.mutate({ id: idea.id, content: withListPlace(idea.content, place) }, { onError: () => setMove(null) });
  };
  const { pageRef, ...drag } = useListDrag(groups[stage], moveTo);
  const counts = { idea: groups.idea.length, next: groups.next.length, doing: groups.doing.length, done: groups.done.length };
  const [left, right] = splitMosaic(groups[stage]);

  const column = (items: typeof left) => (
    <View style={styles.column}>
      {items.map((idea) => (
        <DraggableIdeaTile
          key={idea.id}
          idea={idea}
          sections={sections}
          drag={drag}
          onPress={() => push(listIdeaPage(idea.id))}
          onStep={() => {
            if (idea.content) lists.update.mutate({ id: idea.id, content: stepListProgress(idea.content, 1) });
          }}
        />
      ))}
    </View>
  );

  const searching = text.trim().length > 0;

  return (
    <View ref={pageRef} collapsable={false} style={styles.page}>
      <SheetScroll>
        <ListsAddField text={text} onText={setText} kind={kind} sections={sections} add={add} onDone={done} />

        {searching ? (
          <ListsSearchResults
            add={add}
            text={text}
            kind={kind}
            sections={sections}
            onDone={done}
          />
        ) : (
          <>
            <SheetSection>
              <ListStageSwitch value={stage} onChange={setStage} labels={LIST_STAGE_LABELS} counts={counts} />
              <ListKindChips value={kind} onChange={setKind} sections={sections} allLabel="All" />
            </SheetSection>

            {ideas.isPending ? (
              <SheetCenteredState loading message="Loading your lists…" />
            ) : ideas.isError ? (
              <SheetCenteredState tone="destructive" message="Your lists could not be loaded." />
            ) : groups[stage].length === 0 ? (
              <SheetCenteredState message={`Nothing in ${LIST_STAGE_LABELS[stage]} yet.`} />
            ) : (
              <View style={styles.mosaic}>
                {column(left)}
                {column(right)}
              </View>
            )}

          </>
        )}
      </SheetScroll>
      <ListDragLayer drag={drag} counts={counts} sections={sections} />
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    page: {
      flex: 1,
    },
    status: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
    },
    mosaic: {
      flexDirection: "row",
      gap: theme.spacing["2"],
    },
    column: {
      flex: 1,
      gap: theme.spacing["2"],
    },
    thumbEmpty: {
      backgroundColor: theme.colors.muted,
    },
    ownBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
    },
    ownAdd: {
      flex: 1,
      minWidth: 0,
      minHeight: 44,
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
    },
    ownIcon: {
      width: 36,
      height: 36,
      marginRight: 5,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.muted,
    },
    ownChip: {
      minHeight: 44,
      maxWidth: "45%",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const image = {
    thumb: {
      width: 36,
      height: 50,
      borderRadius: theme.borderRadius.md,
    },
  } satisfies Record<string, ImageStyle>;

  const text = {
    ownText: {
      fontSize: 15,
      lineHeight: 20,
      color: theme.colors.foreground,
    },
    ownTitle: {
      flexShrink: 1,
      fontWeight: "600",
    },
    ownChipLabel: {
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 19,
      fontWeight: "500",
    },
    meta: {
      fontSize: 13,
      lineHeight: 18,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(image), ...StyleSheet.create(text) };
}
