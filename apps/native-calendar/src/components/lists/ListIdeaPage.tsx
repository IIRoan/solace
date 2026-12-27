import React, { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Animated, { Extrapolation, interpolate, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import {
  addListIngredient,
  addListStep,
  addListTodo,
  getErrorMessage,
  isBoardGameGeekLink,
  isListLink,
  LIST_BLOCK_LABELS,
  LIST_DATE_PLAN_FIELDS,
  LIST_PLACES_MAX,
  LIST_STAGE_LABELS,
  LIST_STAGE_SWITCH_LABELS,
  LIST_STAGES,
  LIST_STEPS_MAX,
  LIST_STREAMING_SERVICE_LABELS,
  LIST_TODOS_MAX,
  listCountryName,
  listCountsEpisodes,
  listDetailTabs,
  listIdeaActions,
  listIngredientsToBuy,
  listLinkHost,
  listNoteWording,
  listOfferedBlocks,
  listOwnSite,
  listOwnSiteUrl,
  listPlaceLabel,
  listPlanLabel,
  type listPlanWording,
  listSectionIcon,
  listSectionOf,
  listShownBlocks,
  listSourceSummary,
  listStreamingServiceUrl,
  listTodosSummary,
  listWatchTarget,
  listWhereToWatchRequest,
  removeListIngredient,
  removeListLink,
  removeListPlace,
  removeListStep,
  removeListTodo,
  toggleListIngredient,
  toggleListTodo,
  withListLink,
  withListProgressTotal,
  withListStage,
  type ListBlock,
  type ListDatePlanField,
  type ListDetailTab,
  type ListIdeaAction,
  type ListItemContent,
  type ListPlace,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import { useStoredText } from "@workspace/calendar-client/use-lists";
import type { ThemeTokens } from "@workspace/design-tokens";
import { BottomSheetScrollView, BottomSheetTextInput, type SheetScrollHandle } from "@workspace/native-core/components/BottomSheet";
import { HeaderIconButton } from "@workspace/native-core/components/layout/HeaderIconButton";
import { SheetSubPage, useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetSwitchItem,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { openExternalLink } from "@workspace/native-core/lib/open-external-link";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  useNativeListEventSheet,
  useNativeListIdeas,
  useNativeListPlan,
  useNativeListPlanWording,
  useNativeListSections,
  useNativeListWhereToWatch,
  useNativeListsPreferences,
  useNativeSaveListIdea,
} from "@/hooks/use-lists";
import { mixWithSheet, resolveEventBlockColor, type ResolvedEventColor } from "@/lib/calendar-color-utils";
import { LIST_SECTION_FEATHER, LIST_STAGE_FEATHER } from "@/lib/list-section-icons";
import { LISTS_SETTINGS_PAGE, listMorePage, listStagePage } from "@/lib/lists-sheet";
import { BoardGameGeekCredit } from "./BoardGameGeekCredit";
import { ListDetailTabs } from "./ListControls";
import { ListEpisodeButtons, type EpisodeStep } from "./ListEpisodeButtons";
import { LIST_UNAVAILABLE_MESSAGE } from "./ListIdeaTile";
import { ListPlaceDirections, useOpenListMaps, useOpenListPlaceSearch } from "./ListPlaceSheet";

type FeatherName = keyof typeof Feather.glyphMap;
type Save = (next: ListItemContent) => void;
type Styles = ReturnType<typeof createStyles>;
type TextField = "note" | "when" | ListDatePlanField;
type Jump = "tabs" | "note" | "add" | ListBlock;
type JumpTo = (key: Jump, on: ListDetailTab) => void;
type Measure = (key: Jump | "body", y: number) => void;

/** Room the folded header takes over the top of the page, so a jump never lands under it. */
const HEADER_ROOM = 72;

function confirmDeleteIdea(onDelete: () => void) {
  Alert.alert("Delete this idea?", "It is removed from your lists on every device.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: onDelete },
  ]);
}

/** The five stages for an open idea; picking one moves it there and goes back. */
export function ListStagePage({ id }: { id: string }) {
  const { ideas, update } = useNativeListIdeas();
  const { back } = useSheetPageNavigator();
  const content = ideas.data?.find((candidate) => candidate.id === id)?.content;
  const choose = (stage: ListStage) => {
    if (content && stage !== content.stage) update.mutate({ id, content: withListStage(content, stage) });
    back();
  };
  return (
    <SheetSubPage title="Move to" backLabel="Back">
      <SheetScroll>
        <SheetGroup>
          {LIST_STAGES.map((stage) => (
            <SheetItem
              key={stage}
              label={LIST_STAGE_LABELS[stage]}
              checked={content?.stage === stage}
              onPress={() => choose(stage)}
              accessibilityRole="radio"
              accessibilityState={{ selected: content?.stage === stage }}
            />
          ))}
        </SheetGroup>
      </SheetScroll>
    </SheetSubPage>
  );
}

/** What an open idea keeps out of the way: its name, Move to, its source page and Delete. */
export function ListMorePage({ id, onClose }: { id: string; onClose: () => void }) {
  const { ideas, remove } = useNativeListIdeas();
  const { push } = useSheetPageNavigator();
  const content = ideas.data?.find((candidate) => candidate.id === id)?.content;
  const save = useNativeSaveListIdea(id, content);
  const source = content?.source;
  const deleteIdea = () =>
    confirmDeleteIdea(() => {
      onClose();
      remove.mutate(id);
    });

  return (
    <SheetSubPage title="More" backLabel="Back to idea">
      <SheetScroll>
        {content ? (
          <>
            <SheetSection title="Name">
              <SheetGroup>
                <SheetTextField
                  key={`title:${content.title}`}
                  defaultValue={content.title}
                  maxLength={300}
                  returnKeyType="done"
                  onEndEditing={(event) => {
                    const title = event.nativeEvent.text.replace(/\s+/g, " ").trim();
                    if (title && title !== content.title) save({ ...content, title });
                  }}
                  accessibilityLabel="Name"
                />
              </SheetGroup>
            </SheetSection>
            <SheetGroup>
              <SheetItem
                label="Move to"
                detail={LIST_STAGE_LABELS[content.stage]}
                icon={LIST_STAGE_FEATHER[content.stage]}
                chevron
                onPress={() => push(listStagePage(id))}
              />
              {source ? (
                <SheetItem
                  label={`Open on ${source.site ?? listLinkHost(source.url) ?? "the web"}`}
                  icon="external-link"
                  onPress={() => openExternalLink(source.url)}
                />
              ) : null}
            </SheetGroup>
          </>
        ) : null}
        <SheetButton label="Delete idea" variant="destructive" onPress={deleteIdea} />
      </SheetScroll>
    </SheetSubPage>
  );
}

/** One idea opened in the drawer: its picture or date ticket, quick actions, then a tab for each part of its kind; `onBack` returns to the search it was found in. */
export function ListIdeaPage({ id, onClose, onBack }: { id: string; onClose: () => void; onBack?: () => void }) {
  const { ideas, remove, stepEpisode } = useNativeListIdeas();
  const idea = ideas.data?.find((candidate) => candidate.id === id);

  if (idea?.content) return <IdeaSpotlight id={id} content={idea.content} onStep={(delta) => stepEpisode(id, delta)} onClose={onClose} onBack={onBack} />;
  return (
    <SheetSubPage title="Idea" backLabel={onBack && "Back to search"}>
      {!idea ? (
        <SheetCenteredState loading={ideas.isPending} message={ideas.isPending ? "Loading…" : "This idea is gone."} />
      ) : (
        <SheetScroll>
          <SheetMessage text={LIST_UNAVAILABLE_MESSAGE} />
          <SheetButton
            label="Delete idea"
            variant="destructive"
            onPress={() =>
              confirmDeleteIdea(() => {
                onClose();
                remove.mutate(id);
              })
            }
          />
        </SheetScroll>
      )}
    </SheetSubPage>
  );
}

function WhereToWatchTab({ id, content, save }: { id: string; content: ListItemContent; save: Save }) {
  const { preferences } = useNativeListsPreferences();
  const { push } = useSheetPageNavigator();
  const request = listWhereToWatchRequest(content, preferences);
  const services = useNativeListWhereToWatch(id, request);
  const country = listCountryName(preferences.country);
  const site = listOwnSite(content, preferences);
  const openSettings = () => push(LISTS_SETTINGS_PAGE);

  let answer: React.ReactNode;
  if (!request) {
    answer = (
      <SheetSection footer="Choose your country to see whether Netflix, Prime Video or Crunchyroll has it.">
        <SheetGroup>
          <SheetItem label="Lists settings" icon="settings" chevron onPress={openSettings} />
        </SheetGroup>
      </SheetSection>
    );
  } else if (services.isPending) {
    answer = <SheetMessage text="Checking Netflix, Prime Video and Crunchyroll…" />;
  } else if (services.isSuccess && services.data.length > 0) {
    answer = (
      <SheetGroup>
        {services.data.map((service) => (
          <SheetItem
            key={service}
            label={LIST_STREAMING_SERVICE_LABELS[service]}
            icon="external-link"
            onPress={() => openExternalLink(listStreamingServiceUrl(service, content))}
          />
        ))}
      </SheetGroup>
    );
  } else {
    const category = content.anime ? "anime" : "film and series";
    answer = (
      <SheetSection
        footer={
          services.isError
            ? getErrorMessage(services.error, "Where it streams could not be checked.")
            : `Not on Netflix, Prime Video or Crunchyroll in ${country ?? "your country"}.`
        }
      >
        <SheetGroup>
          {site ? (
            <SheetItem
              label={`Watch on ${listLinkHost(site) ?? "your site"}`}
              icon="external-link"
              tone="accent"
              onPress={() => openExternalLink(listOwnSiteUrl(site, content))}
            />
          ) : (
            <SheetItem label={`Add your ${category} site`} icon="plus" chevron onPress={openSettings} />
          )}
        </SheetGroup>
      </SheetSection>
    );
  }

  return (
    <>
      {answer}
      <SheetGroup>
        <SheetSwitchItem
          label="Anime"
          detail="Opens your anime site when no service has it"
          value={content.anime ?? false}
          onValueChange={(anime) => save({ ...content, anime })}
        />
      </SheetGroup>
      {request ? <SheetMessage text={`Checked for ${country} with JustWatch.`} /> : null}
    </>
  );
}

function ProgressTab({ content, save, onStep }: { content: ListItemContent; save: Save; onStep: EpisodeStep }) {
  const progress = content.progress;
  return (
    <SheetGroup>
      <SheetItem
        label={progress?.total ? `${progress.current} of ${progress.total}` : `${progress?.current ?? 0}`}
        detail="Episodes watched"
        trailing={content.stage === "done" ? <ListEpisodeButtons content={content} onStep={onStep} /> : undefined}
      />
      <SheetTextField
        key={`total:${progress?.total ?? ""}`}
        defaultValue={progress?.total ? String(progress.total) : ""}
        placeholder="Episodes in total"
        keyboardType="number-pad"
        maxLength={6}
        onEndEditing={(event) => {
          const total = Number.parseInt(event.nativeEvent.text, 10);
          const next = Number.isFinite(total) && total > 0 ? total : undefined;
          if (next !== progress?.total) save(withListProgressTotal(content, next));
        }}
        accessibilityLabel="Total"
      />
    </SheetGroup>
  );
}

function IngredientsTab({ content, save }: { content: ListItemContent; save: Save }) {
  const [ingredient, setIngredient] = useState("");
  const toBuy = listIngredientsToBuy(content);
  return (
    <SheetSection footer={content.ingredients.length > 0 ? `${toBuy} to buy` : undefined}>
      <SheetGroup>
        {content.ingredients.map((item, index) => (
          <SheetItem
            key={item.name}
            label={item.name}
            icon={item.have ? "check-square" : "square"}
            onPress={() => save(toggleListIngredient(content, index))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: item.have }}
            trailing={
              <HeaderIconButton
                name="x"
                size={16}
                onPress={() => save(removeListIngredient(content, index))}
                accessibilityLabel={`Remove ${item.name}`}
              />
            }
          />
        ))}
        <SheetTextField
          value={ingredient}
          onChangeText={setIngredient}
          placeholder="Add an ingredient"
          maxLength={200}
          returnKeyType="done"
          onSubmitEditing={() => {
            const next = addListIngredient(content, ingredient);
            if (next !== content) save(next);
            setIngredient("");
          }}
          accessibilityLabel="Add an ingredient"
        />
      </SheetGroup>
    </SheetSection>
  );
}

function StepsTab({ content, save, styles }: { content: ListItemContent; save: Save; styles: Styles }) {
  const [step, setStep] = useState("");
  return (
    <SheetSection footer={content.steps.length === 0 ? "No steps yet. Recipes you paste bring theirs." : undefined}>
      <SheetGroup>
        {content.steps.map((text, index) => (
          <View key={text} style={styles.step}>
            <Text style={styles.stepNumber} accessibilityElementsHidden importantForAccessibility="no">
              {index + 1}
            </Text>
            <Text style={styles.stepText}>{text}</Text>
            <HeaderIconButton
              name="x"
              size={16}
              onPress={() => save(removeListStep(content, index))}
              accessibilityLabel={`Remove step ${index + 1}`}
            />
          </View>
        ))}
        {content.steps.length < LIST_STEPS_MAX ? (
          <SheetTextField
            value={step}
            onChangeText={setStep}
            placeholder="Add a step"
            maxLength={1000}
            returnKeyType="done"
            onSubmitEditing={() => {
              const next = addListStep(content, step);
              if (next !== content) save(next);
              setStep("");
            }}
            accessibilityLabel="Add a step"
          />
        ) : null}
      </SheetGroup>
    </SheetSection>
  );
}

type BlockProps = { content: ListItemContent; save: Save; focus: boolean };

const BLOCK_ICONS: Record<ListBlock, FeatherName> = {
  places: "map-pin",
  todos: "check-square",
  links: "link",
  when: "calendar",
  budget: "credit-card",
};

const PLAN_ICONS: Record<ListDatePlanField, FeatherName> = {
  cost: "credit-card",
};

/** The idea's places, each with a pill per maps app to open it there; tapped, one is changed in the place search, which also finds a new one. */
function PlacesBlock({ content, save, onPlace }: { content: ListItemContent; save: Save; onPlace: (index?: number) => void }) {
  const places = content.places ?? [];
  return (
    <SheetSection title="Places">
      <SheetGroup>
        {places.map((entry, index) => (
          <SheetItem
            key={placeKey(entry)}
            label={entry.name}
            detail={entry.area}
            icon="map-pin"
            onPress={() => onPlace(index)}
            accessibilityLabel={`Change place: ${listPlaceLabel(entry)}`}
            trailing={
              <>
                <ListPlaceDirections place={entry} />
                <HeaderIconButton name="x" size={16} onPress={() => save(removeListPlace(content, index))} accessibilityLabel={`Remove ${entry.name}`} />
              </>
            }
          />
        ))}
        {places.length < LIST_PLACES_MAX ? <SheetItem label="Add a place" icon="plus" tone="accent" onPress={() => onPlace()} /> : null}
      </SheetGroup>
    </SheetSection>
  );
}

function TodosBlock({ content, save, focus }: BlockProps) {
  const [todo, setTodo] = useState("");
  const todos = content.todos ?? [];
  return (
    <SheetSection title="To do" footer={todos.length > 0 ? `${listTodosSummary(content)} done` : undefined}>
      <SheetGroup>
        {todos.map((entry, index) => (
          <SheetItem
            key={entry.text}
            label={entry.text}
            icon={entry.done ? "check-square" : "square"}
            onPress={() => save(toggleListTodo(content, index))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: entry.done }}
            trailing={
              <HeaderIconButton
                name="x"
                size={16}
                onPress={() => save(removeListTodo(content, index))}
                accessibilityLabel={`Remove ${entry.text}`}
              />
            }
          />
        ))}
        {todos.length < LIST_TODOS_MAX ? (
          <SheetTextField
            value={todo}
            onChangeText={setTodo}
            placeholder="Add something to do"
            autoFocus={focus}
            maxLength={300}
            returnKeyType="done"
            onSubmitEditing={() => {
              save(addListTodo(content, todo));
              setTodo("");
            }}
            accessibilityLabel="Add something to do"
          />
        ) : null}
      </SheetGroup>
    </SheetSection>
  );
}

/** Opened from Add, it starts on the new link's fields. */
function LinksBlock({ content, save, initialFocus }: { content: ListItemContent; save: Save; initialFocus: boolean }) {
  const [addingLink, setAddingLink] = useState(initialFocus);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  const addLink = () => {
    const label = linkLabel.trim();
    const url = linkUrl.trim();
    if (!label || !isListLink(url)) {
      setLinkError("Add a name and a link that starts with http or https.");
      return;
    }
    save(withListLink(content, { label, url }));
    setAddingLink(false);
    setLinkLabel("");
    setLinkUrl("");
    setLinkError(null);
  };

  return (
    <SheetSection title="Links">
      <SheetGroup>
        {content.source ? (
          <SheetItem
            label={content.source.site ?? listLinkHost(content.source.url) ?? "Source"}
            detail={listLinkHost(content.source.url) ?? undefined}
            icon="external-link"
            onPress={() => openExternalLink(content.source?.url ?? "")}
          />
        ) : null}
        {content.links.map((link, index) => (
          <SheetItem
            key={link.url}
            label={link.label}
            detail={listLinkHost(link.url) ?? undefined}
            icon="link"
            onPress={() => openExternalLink(link.url)}
            trailing={
              <HeaderIconButton
                name="x"
                size={16}
                onPress={() => save(removeListLink(content, index))}
                accessibilityLabel={`Remove ${link.label}`}
              />
            }
          />
        ))}
        {addingLink ? null : (
          <SheetItem label="Add a link" icon="plus" tone="accent" onPress={() => setAddingLink(true)} />
        )}
      </SheetGroup>
      {addingLink ? (
        <>
          <SheetGroup>
            <SheetTextField
              value={linkLabel}
              onChangeText={setLinkLabel}
              placeholder="Name, like Plex at home"
              autoFocus={initialFocus}
              maxLength={80}
              accessibilityLabel="Link name"
            />
            <SheetTextField
              value={linkUrl}
              onChangeText={setLinkUrl}
              placeholder="https://"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              maxLength={2048}
              onSubmitEditing={addLink}
              accessibilityLabel="Link address"
            />
          </SheetGroup>
          {linkError ? <SheetMessage tone="destructive" text={linkError} /> : null}
          <SheetButton label="Add link" variant="secondary" onPress={addLink} />
        </>
      ) : null}
    </SheetSection>
  );
}

/** A short line of the user's own, saved when they leave it: when it happens or what it costs. */
function LineBlock({
  title,
  field,
  placeholder,
  maxLength,
  content,
  saveText,
  focus,
}: {
  title: string;
  field: "when" | "cost";
  placeholder: string;
  maxLength: number;
  content: ListItemContent;
  saveText: (field: TextField, value: string) => void;
  focus: boolean;
}) {
  return (
    <SheetSection title={title}>
      <SheetGroup>
        <SheetTextField
          key={`${field}:${content[field] ?? ""}`}
          defaultValue={content[field] ?? ""}
          placeholder={placeholder}
          autoFocus={focus}
          maxLength={maxLength}
          returnKeyType="done"
          onEndEditing={(event) => saveText(field, event.nativeEvent.text)}
          accessibilityLabel={title}
        />
      </SheetGroup>
    </SheetSection>
  );
}

function NoteBlock({
  block,
  saveText,
  onPlace,
  ...props
}: BlockProps & { block: ListBlock; saveText: (field: TextField, value: string) => void; onPlace: (index?: number) => void }) {
  switch (block) {
    case "places":
      return <PlacesBlock content={props.content} save={props.save} onPlace={onPlace} />;
    case "todos":
      return <TodosBlock {...props} />;
    case "links":
      return <LinksBlock content={props.content} save={props.save} initialFocus={props.focus} />;
    case "when":
      return <LineBlock title="When" field="when" placeholder="Like 3–17 April, or next spring" maxLength={80} saveText={saveText} {...props} />;
    case "budget":
      return <LineBlock title="Budget" field="cost" placeholder="Like €3,000 for two" maxLength={40} saveText={saveText} {...props} />;
  }
}

/** The note and the blocks an idea holds; Add brings in the rest, each showing for as long as it holds something. */
function NotesTab({
  content,
  save,
  saveText,
  added,
  focus,
  choosing,
  onAdd,
  onPlace,
  onChoosing,
  measure,
  styles,
}: {
  content: ListItemContent;
  save: Save;
  saveText: (field: TextField, value: string) => void;
  added: readonly ListBlock[];
  focus: ListBlock | null;
  choosing: boolean;
  onAdd: (block: ListBlock) => void;
  onPlace: (index?: number) => void;
  onChoosing: (choosing: boolean) => void;
  measure: Measure;
  styles: Styles;
}) {
  const shown = listShownBlocks(content, added);
  const offered = listOfferedBlocks(content, shown);
  const wording = listNoteWording(content.kind);
  const note = useStoredText(content.note ?? "", (text) => saveText("note", text));

  return (
    <>
      {shown.map((block) => (
        <Anchor key={block} name={block} onMeasure={measure}>
          <NoteBlock block={block} content={content} save={save} saveText={saveText} focus={focus === block} onPlace={onPlace} />
        </Anchor>
      ))}

      <Anchor name="note" onMeasure={measure}>
        <SheetSection title={wording.label}>
          <SheetGroup>
            <SheetTextField
              value={note.text}
              onChangeText={note.change}
              placeholder={wording.placeholder}
              multiline
              maxLength={4000}
              onEndEditing={note.leave}
              accessibilityLabel={wording.label}
              style={styles.note}
            />
          </SheetGroup>
        </SheetSection>
      </Anchor>

      {offered.length > 0 ? (
        <Anchor name="add" onMeasure={measure}>
          <SheetGroup>
            <SheetItem
              label={choosing ? "Cancel" : "Add"}
              icon={choosing ? "x" : "plus"}
              tone="accent"
              onPress={() => onChoosing(!choosing)}
            />
            {choosing
              ? offered.map((block) => (
                  <SheetItem
                    key={block}
                    label={LIST_BLOCK_LABELS[block].label}
                    detail={LIST_BLOCK_LABELS[block].detail}
                    icon={BLOCK_ICONS[block]}
                    onPress={() => onAdd(block)}
                  />
                ))
              : null}
          </SheetGroup>
        </Anchor>
      ) : null}
    </>
  );
}

/** Reports where its part sits on the page, so a round button can jump to it. */
function Anchor({
  name,
  onMeasure,
  style,
  children,
}: {
  name: Jump | "body";
  onMeasure: Measure;
  style?: ViewStyle;
  children: ReactNode;
}) {
  return (
    <View style={style} onLayout={(event) => onMeasure(name, event.nativeEvent.layout.y)}>
      {children}
    </View>
  );
}

/** The open tab and the jumps to a part of the page, switching tabs first when the part lives on another. */
function useIdeaJumps(tabs: readonly ListDetailTab[], stage: ListStage) {
  const [tab, setTab] = useState<ListDetailTab>(stage === "done" && tabs.includes("progress") ? "progress" : (tabs[0] ?? "notes"));
  const scrollRef = useRef<SheetScrollHandle>(null);
  const anchors = useRef(new Map<Jump | "body", number>());
  const pendingJump = useRef<Jump | null>(null);

  const scrollToAnchor = (key: Jump) => {
    const body = anchors.current.get("body");
    const y = anchors.current.get(key);
    if (body === undefined || y === undefined) {
      pendingJump.current = key;
      return;
    }
    scrollRef.current?.scrollTo({ y: Math.max(0, body + y - HEADER_ROOM), animated: true });
  };

  // A part on another tab is measured once that tab renders, and the jump finishes then.
  const jump: JumpTo = (key, on) => {
    if (tab !== on && tabs.includes(on)) {
      if (key !== "tabs") anchors.current.delete(key);
      setTab(on);
    }
    scrollToAnchor(key);
  };

  const measure: Measure = (key, y) => {
    anchors.current.set(key, y);
    if (key !== "body" && pendingJump.current === key) {
      pendingJump.current = null;
      scrollToAnchor(key);
    }
  };

  return { tab, setTab, scrollRef, jump, measure };
}

function placeKey(place: ListPlace): string {
  return `${place.name}, ${place.area ?? ""}`;
}

/** The idea's own picture, shown whole at its own shape; a guess by kind holds its place until it loads. */
function Picture({ uri, kind, styles }: { uri: string; kind: string; styles: Styles }) {
  const { width } = useWindowDimensions();
  const [ratio, setRatio] = useState<number | null>(null);
  const shape = ratio ?? (kind === "watch" || kind === "play" ? 2 / 3 : 4 / 3);
  const pictureWidth = Math.min(width - 80, 300 * shape);
  return (
    <Image
      source={{ uri }}
      onLoad={(event) => {
        const { width: loadedWidth, height: loadedHeight } = event.nativeEvent.source;
        if (loadedWidth > 0 && loadedHeight > 0) setRatio(loadedWidth / loadedHeight);
      }}
      resizeMode="cover"
      style={[styles.picture, { width: pictureWidth, height: pictureWidth / shape }]}
      accessibilityIgnoresInvertColors
    />
  );
}

/** Two or more places as one route; past four, the last stop counts the rest. */
function Route({ places, tint, styles }: { places: readonly ListPlace[]; tint: ResolvedEventColor; styles: Styles }) {
  const stops = places.length > 4 ? [...places.slice(0, 3), { name: `+${places.length - 3}` }] : places;
  const inset = `${50 / stops.length}%` as const;
  return (
    <View style={styles.route} accessible accessibilityLabel={`Route: ${places.map((place) => place.name).join(", ")}`}>
      <View style={[styles.routeLine, { left: inset, right: inset, backgroundColor: tint.fg }]} />
      {stops.map((stop) => (
        <View key={placeKey(stop)} style={styles.stop}>
          <View style={[styles.stopDot, { borderColor: tint.fg }]} />
          <Text style={styles.stopName} numberOfLines={2}>
            {stop.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** An idea without a picture: its section's icon, its route and what it holds at a glance. */
function Postcard({
  content,
  section,
  tint,
  styles,
}: {
  content: ListItemContent;
  section: ListSection;
  tint: ResolvedEventColor;
  styles: Styles;
}) {
  const places = content.places ?? [];
  const [onlyPlace] = places;
  const facts: { icon: FeatherName; text: string }[] = [];
  if (places.length === 1 && onlyPlace) facts.push({ icon: "map-pin", text: onlyPlace.name });
  if (content.when) facts.push({ icon: "calendar", text: content.when });
  if (content.cost) facts.push({ icon: "credit-card", text: content.cost });
  return (
    <View style={styles.postcard}>
      <View style={styles.postcardIcon}>
        <Feather name={LIST_SECTION_FEATHER[listSectionIcon(section)]} size={30} color={tint.fg} />
      </View>
      {places.length > 1 ? <Route places={places} tint={tint} styles={styles} /> : null}
      {facts.length > 0 ? (
        <View style={styles.facts}>
          {facts.map((fact) => (
            <View key={fact.icon} style={styles.fact}>
              <Feather name={fact.icon} size={13} color={tint.fg} />
              <Text style={styles.factText} numberOfLines={1}>
                {fact.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A date as a ticket: its name over the perforation, then its day, picked in the event editor, where, picked from Apple Maps, and what it costs, edited in place. */
function DateTicket({
  content,
  section,
  tint,
  plate,
  saveText,
  onSchedule,
  onWhere,
  wording,
  styles,
  theme,
}: {
  content: ListItemContent;
  section: ListSection;
  tint: ResolvedEventColor;
  plate: string;
  saveText: (field: TextField, value: string) => void;
  onSchedule: () => void;
  onWhere: () => void;
  wording: PlanWording;
  styles: Styles;
  theme: ThemeTokens;
}) {
  const { timezone, timeFormat } = useNativeListPlan();
  const planned = content.planned ? listPlanLabel(content.planned, timezone, timeFormat) : null;
  return (
    <View style={styles.ticket}>
      <View style={styles.ticketHead}>
        <Text style={[styles.ticketLabel, { color: tint.fg }]} numberOfLines={1}>
          {section.label}
        </Text>
        <Text style={styles.ticketTitle} accessibilityRole="header">
          {content.title}
        </Text>
      </View>
      <View style={styles.perforation}>
        <View style={[styles.notch, styles.notchLeft, { backgroundColor: plate }]} />
        <View style={styles.dashClip}>
          <View style={styles.dash} />
        </View>
        <View style={[styles.notch, styles.notchRight, { backgroundColor: plate }]} />
      </View>
      <View style={styles.ticketRows}>
        <Pressable
          onPress={onSchedule}
          style={({ pressed }) => [styles.ticketRow, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={planned ? `When, ${planned.day}, ${planned.time}` : `When, ${wording.placeholder.toLowerCase()}`}
          accessibilityHint={wording.opens}
        >
          <Feather name="calendar" size={17} color={tint.fg} />
          <Text style={styles.ticketRowLabel}>When</Text>
          <Text style={[styles.ticketValue, !planned && styles.ticketPlaceholder]} numberOfLines={1}>
            {planned ? `${planned.day} · ${planned.time}` : wording.placeholder}
          </Text>
          <Feather name="chevron-right" size={17} color={theme.colors.mutedForeground} />
        </Pressable>
        <Pressable
          onPress={onWhere}
          style={({ pressed }) => [styles.ticketRow, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={content.place ? `Where, ${listPlaceLabel(content.place)}` : "Where, add a place"}
          accessibilityHint="Finds the place in Apple Maps"
        >
          <Feather name="map-pin" size={17} color={tint.fg} />
          <Text style={styles.ticketRowLabel}>Where</Text>
          <Text style={[styles.ticketValue, !content.place && styles.ticketPlaceholder]} numberOfLines={1}>
            {content.place?.name ?? "Add a place"}
          </Text>
          <Feather name="chevron-right" size={17} color={theme.colors.mutedForeground} />
        </Pressable>
        {LIST_DATE_PLAN_FIELDS.map((row) => (
          <View key={row.field} style={styles.ticketRow}>
            <Feather name={PLAN_ICONS[row.field]} size={17} color={tint.fg} />
            <Text style={styles.ticketRowLabel}>{row.label}</Text>
            <BottomSheetTextInput
              key={`${row.field}:${content[row.field] ?? ""}`}
              defaultValue={content[row.field] ?? ""}
              placeholder={row.placeholder}
              placeholderTextColor={theme.colors.mutedForeground}
              maxLength={row.maxLength}
              returnKeyType="done"
              onEndEditing={(event) => saveText(row.field, event.nativeEvent.text)}
              accessibilityLabel={row.label}
              style={styles.ticketInput}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

function Stars({ content, save, styles, theme }: { content: ListItemContent; save: Save; styles: Styles; theme: ThemeTokens }) {
  return (
    <View style={styles.stars}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Pressable
          key={star}
          onPress={() => save({ ...content, rating: star })}
          style={({ pressed }) => [styles.star, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Rate ${star} of 5`}
          accessibilityState={{ selected: star === content.rating }}
        >
          <Feather
            name="star"
            size={22}
            color={star <= (content.rating ?? 0) ? theme.colors.primaryBase : theme.colors.mutedForeground}
          />
        </Pressable>
      ))}
    </View>
  );
}

type ActionLook = { icon: FeatherName; label: string; accessibilityLabel?: string };

type PlanWording = ReturnType<typeof listPlanWording>;

type SingleAction = Exclude<ListIdeaAction, { type: "episode" }>;

function actionLook(action: SingleAction, content: ListItemContent, watch: { label: string } | null, wording: PlanWording): ActionLook {
  switch (action.type) {
    case "watch":
      return watch
        ? { icon: "play", label: watch.label, accessibilityLabel: `Watch on ${watch.label}` }
        : { icon: "play", label: "Watch", accessibilityLabel: "Where to watch" };
    case "link":
      return { icon: "external-link", label: action.label, accessibilityLabel: `Open ${action.label}` };
    case "when":
      return content.planned
        ? { icon: "calendar", label: "Change day", accessibilityLabel: wording.change }
        : { icon: "calendar", label: "Pick a day", accessibilityLabel: wording.pick };
    case "places":
      return { icon: "map-pin", label: "Places" };
    case "maps":
      return { icon: "navigation", label: "Maps", accessibilityLabel: "Open the place in Maps" };
    case "toBuy":
      return { icon: "shopping-cart", label: action.count > 0 ? `${action.count} to buy` : "Ingredients" };
    case "todos":
      return { icon: "check-square", label: `${action.summary} done`, accessibilityLabel: `To do, ${action.summary} done` };
    case "note":
      return { icon: "edit-3", label: listNoteWording(content.kind).label };
    case "add":
      return { icon: "plus", label: "Add", accessibilityLabel: "Add places, a to-do list or links" };
  }
}

function RoundButton({
  icon,
  label,
  accessibilityLabel,
  accessibilityHint,
  accent,
  chevron,
  onPress,
  styles,
  theme,
}: ActionLook & {
  accessibilityHint?: string;
  accent?: boolean;
  chevron?: boolean;
  onPress: () => void;
  styles: Styles;
  theme: ThemeTokens;
}) {
  const color = accent ? theme.colors.primaryForeground : theme.colors.foreground;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.roundButton, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
    >
      <View style={[styles.roundCircle, accent && styles.roundCircleAccent]}>
        <Feather name={icon} size={22} color={color} />
      </View>
      <View style={styles.roundLabelRow}>
        <Text style={styles.roundLabel} numberOfLines={1}>
          {label}
        </Text>
        {chevron ? <Feather name="chevron-down" size={13} color={theme.colors.mutedForeground} /> : null}
      </View>
    </Pressable>
  );
}

function FloatingButton({
  icon,
  label,
  onPress,
  style,
  styles,
  theme,
}: {
  icon: FeatherName;
  label: string;
  onPress: () => void;
  style: ViewStyle;
  styles: Styles;
  theme: ThemeTokens;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.floating, style, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Feather name={icon} size={20} color={theme.colors.foreground} />
    </Pressable>
  );
}

function IdeaSpotlight({
  id,
  content,
  onStep,
  onClose,
  onBack,
}: {
  id: string;
  content: ListItemContent;
  onStep: EpisodeStep;
  onClose: () => void;
  onBack?: () => void;
}) {
  const openDateEvent = useNativeListEventSheet();
  const schedule = () => openDateEvent(id, content);
  const wording = useNativeListPlanWording(id);
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const { push } = useSheetPageNavigator();
  const { sections } = useNativeListSections();
  const save = useNativeSaveListIdea(id, content);
  const section = listSectionOf(sections, content.kind);
  const tint = resolveEventBlockColor(section.color, theme);
  const plate = mixWithSheet(tint.bg, 0.6, theme);

  const tabs = listDetailTabs(content);
  const { tab, setTab, scrollRef, jump, measure } = useIdeaJumps(tabs, content.stage);
  const [added, setAdded] = useState<ListBlock[]>([]);
  const [focus, setFocus] = useState<ListBlock | null>(null);
  const [choosing, setChoosing] = useState(false);

  const scrollY = useSharedValue(0);
  const foldAt = useSharedValue(100_000);
  const foldedStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.get(), [foldAt.get() - 40, foldAt.get()], [0, 1], Extrapolation.CLAMP),
  }));

  const openPlaceSearch = useOpenListPlaceSearch();
  const openPlace = (index?: number) => openPlaceSearch({ id, target: "places", index });
  const saveText = (field: TextField, value: string) => {
    const trimmed = value.trim();
    if ((content[field] ?? "") !== trimmed) save({ ...content, [field]: trimmed || undefined });
  };

  return (
    <View style={styles.page}>
      <BottomSheetScrollView
        scrollRef={scrollRef}
        onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + theme.spacing["6"] }]}
      >
        <View
          style={[styles.plate, { backgroundColor: plate }]}
          onLayout={(event) => foldAt.set(event.nativeEvent.layout.y + event.nativeEvent.layout.height - HEADER_ROOM)}
        >
          <IdeaPlate
            content={content}
            section={section}
            tint={tint}
            plate={plate}
            saveText={saveText}
            onSchedule={schedule}
            onWhere={() => openPlaceSearch({ id, target: "where" })}
            wording={wording}
            styles={styles}
            theme={theme}
          />
        </View>
        <IdeaHeadline content={content} save={save} styles={styles} theme={theme} />
        <IdeaActions
          id={id}
          content={content}
          onStep={onStep}
          jump={jump}
          onSchedule={schedule}
          onAdd={() => setChoosing(true)}
          styles={styles}
          theme={theme}
        />

        <Anchor name="body" onMeasure={measure} style={styles.body}>
          {tabs.length > 1 ? (
            <Anchor name="tabs" onMeasure={measure}>
              <ListDetailTabs kind={content.kind} tabs={tabs} value={tab} onChange={setTab} />
            </Anchor>
          ) : null}
          {tab === "watch" ? <WhereToWatchTab id={id} content={content} save={save} /> : null}
          {tab === "progress" ? <ProgressTab content={content} save={save} onStep={onStep} /> : null}
          {tab === "ingredients" ? <IngredientsTab content={content} save={save} /> : null}
          {tab === "steps" ? <StepsTab content={content} save={save} styles={styles} /> : null}
          {tab === "notes" ? (
            <NotesTab
              content={content}
              save={save}
              saveText={saveText}
              added={added}
              focus={focus}
              choosing={choosing}
              onAdd={(block) => {
                setAdded([...added, block]);
                setFocus(block);
                setChoosing(false);
                if (block === "places") openPlace();
              }}
              onPlace={openPlace}
              onChoosing={setChoosing}
              measure={measure}
              styles={styles}
            />
          ) : null}
          {content.source && isBoardGameGeekLink(content.source.url) ? <BoardGameGeekCredit href={content.source.url} /> : null}
        </Anchor>
      </BottomSheetScrollView>

      <Animated.View style={[styles.folded, foldedStyle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {content.image ? <Image source={{ uri: content.image }} style={styles.foldedThumb} accessibilityIgnoresInvertColors /> : null}
        <Text style={styles.foldedTitle} numberOfLines={1}>
          {content.title}
        </Text>
      </Animated.View>
      <FloatingButton
        icon={onBack ? "chevron-left" : "chevron-down"}
        label={onBack ? "Back to search" : "Close"}
        onPress={onBack ?? onClose}
        style={styles.closeButton}
        styles={styles}
        theme={theme}
      />
      <FloatingButton
        icon="more-horizontal"
        label="More"
        onPress={() => push(listMorePage(id))}
        style={styles.moreButton}
        styles={styles}
        theme={theme}
      />
    </View>
  );
}

function IdeaPlate({
  content,
  section,
  tint,
  plate,
  saveText,
  onSchedule,
  onWhere,
  wording,
  styles,
  theme,
}: {
  content: ListItemContent;
  section: ListSection;
  tint: ResolvedEventColor;
  plate: string;
  saveText: (field: TextField, value: string) => void;
  onSchedule: () => void;
  onWhere: () => void;
  wording: PlanWording;
  styles: Styles;
  theme: ThemeTokens;
}) {
  if (content.kind === "date") {
    return (
      <DateTicket
        content={content}
        section={section}
        tint={tint}
        plate={plate}
        saveText={saveText}
        onSchedule={onSchedule}
        onWhere={onWhere}
        wording={wording}
        styles={styles}
        theme={theme}
      />
    );
  }
  if (content.image) return <Picture uri={content.image} kind={content.kind} styles={styles} />;
  return <Postcard content={content} section={section} tint={tint} styles={styles} />;
}

/** The title under the picture, where it came from, a show's episodes and, once done, its rating; a date's title is on its ticket. */
function IdeaHeadline({ content, save, styles, theme }: { content: ListItemContent; save: Save; styles: Styles; theme: ThemeTokens }) {
  const done = content.stage === "done";
  if (content.kind === "date" && !done) return null;
  const summary = content.kind === "date" ? null : listSourceSummary(content);
  const current = content.progress?.current ?? 0;
  const total = listCountsEpisodes(content) && !done ? content.progress?.total : undefined;
  return (
    <View style={styles.headline}>
      {content.kind === "date" ? null : (
        <Text style={styles.title} accessibilityRole="header">
          {content.title}
        </Text>
      )}
      {summary ? <Text style={styles.meta}>{summary}</Text> : null}
      {total ? (
        <View style={styles.progress} accessible accessibilityLabel={`${current} of ${total} episodes watched`}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.min(100, (current / total) * 100)}%` }]} />
          </View>
          <Text style={styles.progressText}>
            {current} of {total}
          </Text>
        </View>
      ) : null}
      {done ? <Stars content={content} save={save} styles={styles} theme={theme} /> : null}
    </View>
  );
}

/** The idea's stage, the one thing to do with it and the next small step, as quick actions. */
function IdeaActions({
  id,
  content,
  onStep,
  jump,
  onSchedule,
  onAdd,
  styles,
  theme,
}: {
  id: string;
  content: ListItemContent;
  onStep: EpisodeStep;
  jump: JumpTo;
  onSchedule: () => void;
  onAdd: () => void;
  styles: Styles;
  theme: ThemeTokens;
}) {
  const { push } = useSheetPageNavigator();
  const openMaps = useOpenListMaps();
  const wording = useNativeListPlanWording(id);
  const { preferences } = useNativeListsPreferences();
  const services = useNativeListWhereToWatch(id, listWhereToWatchRequest(content, preferences));
  const watch = listWatchTarget(content, services.data, listOwnSite(content, preferences));
  const [main, next] = listIdeaActions(content);

  const run = (action: SingleAction) => {
    switch (action.type) {
      case "watch":
        if (watch) openExternalLink(watch.url);
        else jump("tabs", "watch");
        return;
      case "link":
        openExternalLink(action.url);
        return;
      case "maps":
        openMaps(action.place);
        return;
      case "when":
        onSchedule();
        return;
      case "places":
        jump("places", "notes");
        return;
      case "toBuy":
        jump("tabs", "ingredients");
        return;
      case "todos":
        jump("todos", "notes");
        return;
      case "note":
        jump("note", "notes");
        return;
      case "add":
        onAdd();
        jump("add", "notes");
        return;
    }
  };

  const control = (action: ListIdeaAction, accent: boolean) => {
    if (action.type === "episode") {
      return (
        <View style={styles.roundButton}>
          <View style={styles.episodeButtons}>
            <ListEpisodeButtons content={content} onStep={onStep} />
          </View>
          <Text style={styles.roundLabel} accessibilityLiveRegion="polite">
            {content.progress?.total && content.progress.current >= content.progress.total ? "All watched" : `${content.progress?.current ?? 0} watched`}
          </Text>
        </View>
      );
    }
    return <RoundButton {...actionLook(action, content, watch, wording)} accent={accent} onPress={() => run(action)} styles={styles} theme={theme} />;
  };

  return (
    <View style={styles.actions}>
      <RoundButton
        icon={LIST_STAGE_FEATHER[content.stage]}
        label={LIST_STAGE_SWITCH_LABELS[content.stage]}
        accessibilityLabel={`Stage: ${LIST_STAGE_SWITCH_LABELS[content.stage]}`}
        accessibilityHint="Moves the idea to another stage"
        chevron
        onPress={() => push(listStagePage(id))}
        styles={styles}
        theme={theme}
      />
      {control(main, true)}
      {control(next, false)}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const buttonTop = theme.spacing["3"] + theme.spacing["2"];
  const buttonInset = theme.spacing["4"] + theme.spacing["2"];
  const view = {
    page: {
      flex: 1,
      minHeight: 0,
    },
    content: {
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["3"],
      gap: theme.spacing["5"],
    },
    plate: {
      alignItems: "center",
      paddingTop: 64,
      paddingBottom: theme.spacing["6"],
      paddingHorizontal: theme.spacing["4"],
      borderRadius: theme.borderRadius["2xl"],
    },
    floating: {
      position: "absolute",
      top: buttonTop,
      width: 40,
      height: 40,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.card,
    },
    closeButton: {
      left: buttonInset,
    },
    moreButton: {
      right: buttonInset,
    },
    folded: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      height: HEADER_ROOM,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing["2"],
      paddingTop: buttonTop - theme.spacing["2"],
      paddingHorizontal: buttonInset + 40 + theme.spacing["3"],
      backgroundColor: theme.colors.card,
      pointerEvents: "none",
    },
    postcard: {
      alignSelf: "stretch",
      alignItems: "center",
      gap: theme.spacing["4"],
    },
    postcardIcon: {
      width: 72,
      height: 72,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius["2xl"],
      backgroundColor: theme.colors.card,
    },
    route: {
      alignSelf: "stretch",
      flexDirection: "row",
    },
    routeLine: {
      position: "absolute",
      top: 5,
      height: 2,
      opacity: 0.35,
    },
    stop: {
      flex: 1,
      minWidth: 0,
      alignItems: "center",
      gap: theme.spacing["2"],
      paddingHorizontal: theme.spacing["1"],
    },
    stopDot: {
      width: 12,
      height: 12,
      borderWidth: 2,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.card,
    },
    facts: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "center",
      gap: theme.spacing["2"],
    },
    fact: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      maxWidth: "100%",
      height: 30,
      paddingHorizontal: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.card,
    },
    ticket: {
      alignSelf: "stretch",
      overflow: "hidden",
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.card,
    },
    ticketHead: {
      gap: theme.spacing["1"],
      paddingHorizontal: theme.spacing["5"],
      paddingTop: theme.spacing["5"],
      paddingBottom: theme.spacing["3"],
    },
    perforation: {
      flexDirection: "row",
      alignItems: "center",
      height: 20,
    },
    notch: {
      position: "absolute",
      top: 0,
      width: 20,
      height: 20,
      borderRadius: theme.borderRadius.full,
    },
    notchLeft: {
      left: -10,
    },
    notchRight: {
      right: -10,
    },
    dashClip: {
      flex: 1,
      height: 1,
      marginHorizontal: theme.spacing["4"],
      overflow: "hidden",
    },
    dash: {
      height: 2,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: theme.colors.border,
    },
    ticketRows: {
      paddingHorizontal: theme.spacing["5"],
      paddingTop: theme.spacing["1"],
      paddingBottom: theme.spacing["3"],
    },
    ticketRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["3"],
      minHeight: 44,
    },
    headline: {
      alignItems: "center",
      gap: theme.spacing["1"],
    },
    progress: {
      alignSelf: "stretch",
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["3"],
      paddingTop: theme.spacing["2"],
      paddingHorizontal: theme.spacing["6"],
    },
    progressTrack: {
      flex: 1,
      height: 4,
      overflow: "hidden",
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    progressFill: {
      height: 4,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.primaryBase,
    },
    actions: {
      flexDirection: "row",
      justifyContent: "center",
      gap: theme.spacing["4"],
    },
    roundButton: {
      width: 96,
      alignItems: "center",
      gap: 6,
    },
    roundCircle: {
      width: 56,
      height: 56,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    roundCircleAccent: {
      backgroundColor: theme.colors.primaryBase,
    },
    roundLabelRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
      maxWidth: "100%",
    },
    body: {
      gap: theme.spacing["6"],
    },
    episodeButtons: {
      height: 56,
      justifyContent: "center",
    },
    stars: {
      flexDirection: "row",
      gap: theme.spacing["1"],
    },
    step: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing["3"],
      minHeight: 48,
      paddingVertical: theme.spacing["2"],
      paddingLeft: theme.spacing["4"],
      paddingRight: theme.spacing["1"],
    },
    star: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const image = {
    picture: {
      borderRadius: theme.borderRadius.xl,
    },
    foldedThumb: {
      width: 28,
      height: 28,
      borderRadius: theme.borderRadius.md,
    },
  } satisfies Record<string, ImageStyle>;

  const text = {
    title: {
      fontSize: 22,
      lineHeight: 28,
      fontWeight: "700",
      textAlign: "center",
      color: theme.colors.foreground,
    },
    meta: {
      fontSize: 14,
      lineHeight: 19,
      textAlign: "center",
      color: theme.colors.mutedForeground,
    },
    foldedTitle: {
      flexShrink: 1,
      fontSize: 16,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    stopName: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "500",
      textAlign: "center",
      color: theme.colors.foreground,
    },
    factText: {
      flexShrink: 1,
      fontSize: 13,
      fontWeight: "500",
      color: theme.colors.foreground,
    },
    ticketLabel: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "600",
      textTransform: "uppercase",
      letterSpacing: 0.6,
    },
    ticketTitle: {
      fontSize: 22,
      lineHeight: 28,
      fontWeight: "700",
      color: theme.colors.foreground,
    },
    ticketRowLabel: {
      width: 52,
      fontSize: 14,
      color: theme.colors.mutedForeground,
    },
    ticketInput: {
      flex: 1,
      minWidth: 0,
      minHeight: 44,
      paddingVertical: 0,
      fontSize: 16,
      color: theme.colors.foreground,
    },
    ticketValue: {
      flex: 1,
      minWidth: 0,
      fontSize: 16,
      color: theme.colors.foreground,
    },
    ticketPlaceholder: {
      color: theme.colors.mutedForeground,
    },
    progressText: {
      fontSize: 13,
      color: theme.colors.mutedForeground,
      fontVariant: ["tabular-nums"],
    },
    roundLabel: {
      fontVariant: ["tabular-nums"],
      flexShrink: 1,
      fontSize: 12,
      lineHeight: 16,
      fontWeight: "500",
      color: theme.colors.foreground,
    },
    note: {
      minHeight: 88,
      textAlignVertical: "top",
    },
    stepNumber: {
      width: 18,
      paddingTop: 11,
      fontSize: 14,
      lineHeight: 20,
      fontWeight: "600",
      color: theme.colors.mutedForeground,
      fontVariant: ["tabular-nums"],
    },
    stepText: {
      flex: 1,
      minWidth: 0,
      paddingTop: 11,
      fontSize: 15,
      lineHeight: 20,
      color: theme.colors.foreground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(image), ...StyleSheet.create(text) };
}
