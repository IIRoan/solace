import React, { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ActivityIndicator,
  type FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { scheduleOnRN } from "react-native-worklets";
import Animated, { useAnimatedScrollHandler, useSharedValue, type SharedValue } from "react-native-reanimated";
import { Feather } from "@expo/vector-icons";
import {
  BOARD_GAME_GEEK_URL,
  LIST_SEARCH_LABEL,
  LIST_STAGE_LABELS,
  groupListIdeas,
  isBoardGameGeekLink,
  isListLink,
  listLinkHost,
  listOrderAt,
  listSearchQuery,
  listSearchResultSummary,
  listSectionIcon,
  listSectionOf,
  listShownStages,
  withListMove,
  withListPlace,
  type ListIdea,
  type ListMove,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetSection,
  type SheetItemProps,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useFadeInAfterPaint } from "@workspace/native-core/hooks/use-fade-in-after-paint";
import { useKeyboard } from "@workspace/native-core/hooks/use-keyboard";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  useNativeAddListIdea,
  useNativeListIdeas,
  useNativeListDateEvents,
  useNativeListPicturesRefresh,
  useNativeListSearch,
  useNativeListSections,
  useNativeListsPreferences,
} from "@/hooks/use-lists";
import { resolveEventBlockColor } from "@/lib/calendar-color-utils";
import { LIST_SECTION_FEATHER } from "@/lib/list-section-icons";
import { pagerIndexAt, splitMosaic } from "@/lib/lists-sheet";
import { BoardGameGeekCredit } from "./BoardGameGeekCredit";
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
        <View style={styles.bleed}>
          <ListKindChips
            value={target.id}
            onChange={(next) => {
              setChosen(next);
              setPicking(false);
            }}
            sections={sections}
          />
        </View>
      ) : null}
    </>
  );
}

/** Fades its content in once painted, so titles show up as their site answers. */
function Arriving({ children }: { children: ReactNode }) {
  const fade = useFadeInAfterPaint(220);
  return <Animated.View style={fade}>{children}</Animated.View>;
}

/** A result row that fades in; it takes SheetItem's props so SheetGroup still lines its divider up under the text. */
function ArrivingItem(props: SheetItemProps) {
  return (
    <Arriving>
      <SheetItem {...props} />
    </Arriving>
  );
}

/** The sites a search asks, each spinning until it answers, since they can take seconds. */
function SiteChips({ sites }: { sites: ReturnType<typeof useNativeListSearch>["sites"] }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.chips}>
      {sites.map((site) => (
        <View
          key={site.source}
          style={styles.chip}
          accessible
          accessibilityLabel={`${site.label}, ${site.done ? "answered" : "searching"}`}
        >
          <View style={styles.chipMark}>
            {site.done ? (
              <Arriving>
                <Feather name="check" size={12} color={theme.colors.primaryBase} />
              </Arriving>
            ) : (
              <ActivityIndicator size="small" color={theme.colors.mutedForeground} style={styles.chipSpinner} />
            )}
          </View>
          <Text style={[styles.chipLabel, site.done && styles.chipDone]}>{site.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** What typing in the add field shows in place of the board: one list of matching titles across every site, or the link. */
function ListsSearchResults({
  add,
  text,
  kind,
  onDone,
}: {
  add: ReturnType<typeof useNativeAddListIdea>;
  text: string;
  kind: string | null;
  onDone: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const { results, sites, message } = useNativeListSearch(text, kind, text === submitted);
  const value = text.trim();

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
      {listSearchQuery(value) !== null && text !== submitted ? (
        <SheetGroup>
          <SheetItem icon="search" label={LIST_SEARCH_LABEL} wrap onPress={() => setSubmitted(text)} />
        </SheetGroup>
      ) : null}
      {listSearchQuery(value) !== null && text === submitted ? <SiteChips sites={sites} /> : null}
      {results.length > 0 ? (
        <Arriving>
          <SheetSection>
            <SheetGroup>
              {results.map((result) => (
                <ArrivingItem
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
        </Arriving>
      ) : null}
      {results.some((result) => isBoardGameGeekLink(result.url)) ? <BoardGameGeekCredit href={BOARD_GAME_GEEK_URL} /> : null}
      {message ? <Text style={[styles.meta, styles.status]}>{message}</Text> : null}
    </>
  );
}

/** What is being added, while a title or link is on its way in. */
function AddingStatus({ adding }: { adding: string | null }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  if (!adding) return null;
  return (
    <View style={styles.status} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={theme.colors.mutedForeground} />
      <Text style={styles.meta}>{isListLink(adding) ? "Reading the link…" : `Adding ${adding}…`}</Text>
    </View>
  );
}

/** Typing in the bottom bar: the typed text as an idea of the user's own, then matching titles or the link. */
function ListsSearchView({
  text,
  kind,
  sections,
  add,
  onDone,
}: {
  text: string;
  kind: string | null;
  sections: readonly ListSection[];
  add: ReturnType<typeof useNativeAddListIdea>;
  onDone: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const value = text.trim();
  // The keyboard and the bar riding on it cover the list's foot, so the last results scroll up above them.
  const { settledInset } = useKeyboard();
  return (
    <ScrollView
      contentContainerStyle={[styles.results, { paddingBottom: theme.spacing["6"] + settledInset }]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {isListLink(value) ? null : (
        <OwnIdeaBar
          value={value}
          kind={kind}
          sections={sections}
          onAdd={(sectionId) => {
            add.addTitle(value, sectionId);
            onDone();
          }}
        />
      )}
      <AddingStatus adding={add.adding} />
      <ListsSearchResults add={add} text={text} kind={kind} onDone={onDone} />
    </ScrollView>
  );
}

/** The stages side by side, a page wide each, swiped through or chosen on the switch above; a lifted tile holds them still. */
function StagePager({
  stages,
  shown,
  pagerRef,
  progress,
  locked,
  onSettle,
  renderStage,
}: {
  stages: readonly ListStage[];
  shown: ListStage;
  pagerRef: RefObject<FlatList<ListStage> | null>;
  progress: SharedValue<number>;
  locked: boolean;
  onSettle: (stage: ListStage) => void;
  renderStage: (stage: ListStage) => ReactNode;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [width, setWidth] = useState(0);
  const { settledInset } = useKeyboard();
  // Only a swipe moves the tabs as it goes; a tapped tab's own scroll would flick through the stages between.
  const swiping = useSharedValue(false);
  const count = stages.length;
  const follow = (index: number) => {
    const next = stages[index];
    if (next) onSettle(next);
  };
  const scroll = useAnimatedScrollHandler({
    onBeginDrag: () => {
      swiping.set(true);
    },
    onScroll: ({ contentOffset }) => {
      if (!width) return;
      const previous = pagerIndexAt(progress.get(), 1, count);
      const next = pagerIndexAt(contentOffset.x, width, count);
      progress.set(contentOffset.x / width);
      if (swiping.get() && next !== previous) scheduleOnRN(follow, next);
    },
    onMomentumEnd: ({ contentOffset }) => {
      swiping.set(false);
      if (width) scheduleOnRN(follow, pagerIndexAt(contentOffset.x, width, count));
    },
  });
  return (
    <View style={styles.page} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 ? (
        <Animated.FlatList<ListStage>
          key={`${stages.length}:${width}`}
          ref={pagerRef}
          data={stages}
          keyExtractor={(stage) => stage}
          extraData={[renderStage, settledInset]}
          horizontal
          pagingEnabled
          scrollEnabled={!locked}
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={Math.max(stages.indexOf(shown), 0)}
          getItemLayout={(_data, index) => ({ length: width, offset: width * index, index })}
          // A new pager starts on the shown stage without a scroll event, so the stage pill is placed there by hand.
          onLayout={() => progress.set(Math.max(stages.indexOf(shown), 0))}
          scrollEventThrottle={16}
          onScroll={scroll}
          renderItem={({ item }) => (
            <ScrollView
              style={{ width }}
              contentContainerStyle={[styles.stagePage, { paddingBottom: theme.spacing["6"] + settledInset }]}
              keyboardShouldPersistTaps="handled"
              scrollEnabled={!locked}
              showsVerticalScrollIndicator={false}
              accessibilityElementsHidden={item !== shown}
              importantForAccessibility={item === shown ? "auto" : "no-hide-descendants"}
            >
              {renderStage(item)}
            </ScrollView>
          )}
        />
      ) : null}
    </View>
  );
}

/** The Lists page: stage tabs and a section filter over the stages, swiped through side by side; typing in the bottom bar swaps them for results. */
export function ListsBoardPage({
  text,
  onAdded,
  onOpenIdea,
}: {
  text: string;
  onAdded: () => void;
  onOpenIdea: (id: string) => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const lists = useNativeListIdeas();
  useNativeListPicturesRefresh();
  useNativeListDateEvents();
  const { ideas } = lists;
  const add = useNativeAddListIdea(lists);
  const [stage, setStage] = useState<ListStage>("idea");
  const [chosenKind, setKind] = useState<string | null>(null);
  const { sections } = useNativeListSections();
  const { preferences } = useNativeListsPreferences();
  // A section removed here or by the other account falls back to every idea.
  const kind = sections.some((section) => section.id === chosenKind) ? chosenKind : null;
  const [move, setMove] = useState<ListMove | null>(null);
  const pager = useRef<FlatList<ListStage>>(null);
  const progress = useSharedValue(0);

  const groups = groupListIdeas(withListMove(ideas.data ?? [], move), kind, sections);
  const moveTo = (idea: ListIdea, target: ListStage, index: number) => {
    if (!idea.content) return;
    const at = new Date();
    const others = groups[target].filter((other) => other.id !== idea.id);
    const place = { id: idea.id, stage: target, order: listOrderAt(others, index, at.getTime()), at: at.toISOString() };
    setMove(place);
    lists.update.mutate({ id: idea.id, content: withListPlace(idea.content, place) }, { onError: () => setMove(null) });
  };
  const stages = listShownStages(preferences);
  // A stage hidden from the toolbar falls back to Ideas.
  const shownStage = stages.includes(stage) ? stage : "idea";
  const { pageRef, ...drag } = useListDrag(groups[shownStage], moveTo);
  const counts = {
    idea: groups.idea.length,
    next: groups.next.length,
    doing: groups.doing.length,
    hold: groups.hold.length,
    done: groups.done.length,
  };
  const showStage = (next: ListStage, animated = true) => {
    setStage(next);
    pager.current?.scrollToIndex({ index: Math.max(stages.indexOf(next), 0), animated });
  };
  const done = () => {
    onAdded();
    showStage("idea", false);
  };

  const column = (items: readonly ListIdea[]) => (
    <View style={styles.column}>
      {items.map((idea) => (
        <DraggableIdeaTile
          key={idea.id}
          idea={idea}
          sections={sections}
          drag={drag}
          onPress={() => onOpenIdea(idea.id)}
        />
      ))}
    </View>
  );
  const stagePage = (item: ListStage) => {
    if (groups[item].length === 0) return <SheetCenteredState message={`Nothing in ${LIST_STAGE_LABELS[item]} yet.`} />;
    const [left, right] = splitMosaic(groups[item]);
    return (
      <View style={styles.mosaic}>
        {column(left)}
        {column(right)}
      </View>
    );
  };

  let body: ReactNode;
  if (ideas.isPending) body = <SheetCenteredState loading message="Loading your lists…" />;
  else if (ideas.isError) body = <SheetCenteredState tone="destructive" message="Your lists could not be loaded." />;
  else
    body = (
      <StagePager
        stages={stages}
        shown={shownStage}
        pagerRef={pager}
        progress={progress}
        locked={drag.lifted !== null}
        onSettle={setStage}
        renderStage={stagePage}
      />
    );

  return (
    <View ref={pageRef} collapsable={false} style={styles.page}>
      {text.trim() ? (
        <ListsSearchView text={text} kind={kind} sections={sections} add={add} onDone={done} />
      ) : (
        <>
          <View style={styles.header}>
            <AddingStatus adding={add.adding} />
            <ListStageSwitch value={shownStage} onChange={showStage} stages={stages} counts={counts} progress={progress} />
            <ListKindChips value={kind} onChange={setKind} sections={sections} allLabel="All" />
          </View>
          {body}
        </>
      )}
      <ListDragLayer drag={drag} counts={counts} sections={sections} />
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    page: {
      flex: 1,
      minHeight: 0,
    },
    header: {
      gap: theme.spacing["2"],
      paddingTop: theme.spacing["3"],
      paddingBottom: theme.spacing["3"],
    },
    bleed: {
      marginHorizontal: -theme.spacing["4"],
    },
    results: {
      gap: theme.spacing["6"],
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["3"],
      paddingBottom: theme.spacing["6"],
    },
    stagePage: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["3"],
      paddingBottom: theme.spacing["6"],
    },
    status: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["4"],
    },
    chips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
      paddingHorizontal: theme.spacing["4"],
    },
    chip: {
      height: 28,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingLeft: theme.spacing["2"],
      paddingRight: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    chipMark: {
      width: 12,
      height: 12,
      alignItems: "center",
      justifyContent: "center",
    },
    chipSpinner: {
      transform: [{ scale: 0.6 }],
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
    chipLabel: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "500",
      color: theme.colors.mutedForeground,
    },
    chipDone: {
      color: theme.colors.foreground,
    },
    meta: {
      fontSize: 13,
      lineHeight: 18,
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(image), ...StyleSheet.create(text) };
}
