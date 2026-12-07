import React, { useMemo, useState } from "react";
import { Alert, Image, Pressable, StyleSheet, Text, View, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  addListIngredient,
  addListPlace,
  addListStep,
  addListTodo,
  getErrorMessage,
  isListLink,
  LIST_BLOCK_LABELS,
  LIST_PLACES_MAX,
  LIST_STAGE_LABELS,
  LIST_STAGE_SWITCH_LABELS,
  LIST_STAGES,
  LIST_STEPS_MAX,
  LIST_STREAMING_SERVICE_LABELS,
  LIST_TODOS_MAX,
  listCountryName,
  listIngredientsToBuy,
  listDetailTabs,
  listLinkHost,
  listOfferedBlocks,
  listOwnSite,
  listOwnSiteUrl,
  listPlaceMapsUrl,
  listShownBlocks,
  listSourceSummary,
  listStreamingServiceUrl,
  listTodosSummary,
  listWhereToWatchRequest,
  parseListItemContent,
  removeListIngredient,
  removeListLink,
  removeListPlace,
  removeListStep,
  removeListTodo,
  stepListProgress,
  toggleListIngredient,
  toggleListTodo,
  withListLink,
  withListProgressTotal,
  withListStage,
  type ListBlock,
  type ListDetailTab,
  type ListItemContent,
  type ListStage,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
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
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useNativeListIdeas, useNativeListWhereToWatch, useNativeListsPreferences } from "../../hooks/use-lists";
import { LISTS_SETTINGS_PAGE, listStagePage } from "../../lib/lists-sheet";
import { ListDetailTabs } from "./ListControls";
import { LIST_UNAVAILABLE_MESSAGE } from "./ListIdeaTile";

/** The open idea's stage in the drawer's header; tapping it opens Move to, the one way to move it without dragging its tile. */
function StageButton({ id, stage }: { id: string; stage: ListStage }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { push } = useSheetPageNavigator();
  const label = LIST_STAGE_SWITCH_LABELS[stage];
  return (
    <Pressable
      onPress={() => push(listStagePage(id))}
      hitSlop={6}
      style={({ pressed }) => [styles.stageButton, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={`Stage: ${label}`}
      accessibilityHint="Moves the idea to another stage"
    >
      <View style={styles.stageDot} />
      <Text style={styles.stageLabel} numberOfLines={1}>
        {label}
      </Text>
      <Feather name="chevron-down" size={15} color={theme.colors.foreground} />
    </Pressable>
  );
}

/** The four stages for an open idea; picking one moves it there and goes back to the idea. */
export function ListStagePage({ id }: { id: string }) {
  const { ideas, update } = useNativeListIdeas();
  const { back } = useSheetPageNavigator();
  const content = ideas.data?.find((candidate) => candidate.id === id)?.content;
  const choose = (stage: ListStage) => {
    if (content && stage !== content.stage) update.mutate({ id, content: withListStage(content, stage) });
    back();
  };
  return (
    <SheetSubPage title="Move to" backLabel="Back to idea">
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

/** One idea opened in the drawer: its stage and rating, then a tab for each part of its kind, saved as they change. */
export function ListIdeaPage({ id }: { id: string }) {
  const { ideas, update, remove } = useNativeListIdeas();
  const { back } = useSheetPageNavigator();
  const idea = ideas.data?.find((candidate) => candidate.id === id);

  const confirmDelete = () =>
    Alert.alert("Delete this idea?", "It is removed from your lists on every device.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          back();
          remove.mutate(id);
        },
      },
    ]);

  return (
    <SheetSubPage
      title={idea?.content?.title ?? "Idea"}
      backLabel="Back to Lists"
      rightAction={idea?.content ? <StageButton id={id} stage={idea.content.stage} /> : undefined}
    >
      {!idea ? (
        <SheetCenteredState loading={ideas.isPending} message={ideas.isPending ? "Loading…" : "This idea is gone."} />
      ) : idea.content ? (
        <IdeaDetails
          id={id}
          content={idea.content}
          onSave={(content) => update.mutate({ id, content })}
          onDelete={confirmDelete}
        />
      ) : (
        <SheetScroll>
          <SheetMessage text={LIST_UNAVAILABLE_MESSAGE} />
          <SheetButton label="Delete idea" variant="destructive" onPress={confirmDelete} />
        </SheetScroll>
      )}
    </SheetSubPage>
  );
}

type Save = (next: ListItemContent) => void;
type Styles = ReturnType<typeof createStyles>;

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

/** A game's platform, filled in from its store link, and that store page. */
function ProgressTab({ content, save, styles }: { content: ListItemContent; save: Save; styles: Styles }) {
  const progress = content.progress;
  return (
    <SheetGroup>
      <SheetItem
        label={progress?.total ? `${progress.current} of ${progress.total}` : `${progress?.current ?? 0}`}
        detail="Episodes watched"
        trailing={
          <View style={styles.stepper}>
            <HeaderIconButton name="minus" onPress={() => save(stepListProgress(content, -1))} accessibilityLabel="One less" />
            <HeaderIconButton name="plus" onPress={() => save(stepListProgress(content, 1))} accessibilityLabel="One more" />
          </View>
        }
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

function PlanTab({ content, saveText }: { content: ListItemContent; saveText: (field: TextField, value: string) => void }) {
  return (
    <SheetGroup>
      <SheetTextField
        defaultValue={content.place ?? ""}
        placeholder="Where"
        maxLength={200}
        onEndEditing={(event) => saveText("place", event.nativeEvent.text)}
        accessibilityLabel="Where"
      />
      <SheetTextField
        defaultValue={content.cost ?? ""}
        placeholder="Cost, like about €20"
        maxLength={40}
        onEndEditing={(event) => saveText("cost", event.nativeEvent.text)}
        accessibilityLabel="Cost"
      />
    </SheetGroup>
  );
}

type TextField = "note" | "place" | "cost" | "when";
type BlockProps = { content: ListItemContent; save: Save; focus: boolean };

const BLOCK_ICONS: Record<ListBlock, keyof typeof Feather.glyphMap> = {
  places: "map-pin",
  todos: "check-square",
  links: "link",
  when: "calendar",
  budget: "credit-card",
};

function PlacesBlock({ content, save, focus }: BlockProps) {
  const [place, setPlace] = useState("");
  const places = content.places ?? [];
  return (
    <SheetSection title="Places" footer={places.length > 0 ? "Tap a place to open it in Maps." : undefined}>
      <SheetGroup>
        {places.map((entry, index) => (
          <SheetItem
            key={`${entry.name}, ${entry.area ?? ""}`}
            label={entry.name}
            detail={entry.area}
            icon="map-pin"
            onPress={() => openExternalLink(listPlaceMapsUrl(entry))}
            accessibilityLabel={`${entry.name}${entry.area ? `, ${entry.area}` : ""}, open in Maps`}
            trailing={
              <HeaderIconButton
                name="x"
                size={16}
                onPress={() => save(removeListPlace(content, index))}
                accessibilityLabel={`Remove ${entry.name}`}
              />
            }
          />
        ))}
        {places.length < LIST_PLACES_MAX ? (
          <SheetTextField
            value={place}
            onChangeText={setPlace}
            placeholder="Add a place, like Nara Park, Nara"
            autoFocus={focus}
            maxLength={402}
            returnKeyType="done"
            onSubmitEditing={() => {
              save(addListPlace(content, place));
              setPlace("");
            }}
            accessibilityLabel="Add a place"
          />
        ) : null}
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
  ...props
}: BlockProps & { block: ListBlock; saveText: (field: TextField, value: string) => void }) {
  switch (block) {
    case "places":
      return <PlacesBlock {...props} />;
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
  styles,
}: {
  content: ListItemContent;
  save: Save;
  saveText: (field: TextField, value: string) => void;
  styles: Styles;
}) {
  const [added, setAdded] = useState<ListBlock[]>([]);
  const [focus, setFocus] = useState<ListBlock | null>(null);
  const [choosing, setChoosing] = useState(false);
  const shown = listShownBlocks(content, added);
  const offered = listOfferedBlocks(content, shown);

  return (
    <>
      {shown.map((block) => (
        <NoteBlock key={block} block={block} content={content} save={save} saveText={saveText} focus={focus === block} />
      ))}

      <SheetSection title="Note">
        <SheetGroup>
          <SheetTextField
            defaultValue={content.note ?? ""}
            placeholder="Anything to remember"
            multiline
            maxLength={4000}
            onEndEditing={(event) => saveText("note", event.nativeEvent.text)}
            accessibilityLabel="Note"
            style={styles.note}
          />
        </SheetGroup>
      </SheetSection>

      {offered.length > 0 ? (
        <SheetGroup>
          <SheetItem
            label={choosing ? "Cancel" : "Add"}
            icon={choosing ? "x" : "plus"}
            tone="accent"
            onPress={() => setChoosing(!choosing)}
          />
          {choosing
            ? offered.map((block) => (
                <SheetItem
                  key={block}
                  label={LIST_BLOCK_LABELS[block].label}
                  detail={LIST_BLOCK_LABELS[block].detail}
                  icon={BLOCK_ICONS[block]}
                  onPress={() => {
                    setAdded([...added, block]);
                    setFocus(block);
                    setChoosing(false);
                  }}
                />
              ))
            : null}
        </SheetGroup>
      ) : null}
    </>
  );
}

/** The title, edited in place as a heading; Return finishes. */
function TitleField({ content, save, styles }: { content: ListItemContent; save: Save; styles: Styles }) {
  return (
    <SheetTextField
      key={`title:${content.title}`}
      defaultValue={content.title}
      multiline
      submitBehavior="blurAndSubmit"
      returnKeyType="done"
      maxLength={300}
      onEndEditing={(event) => {
        const title = event.nativeEvent.text.replace(/\s+/g, " ").trim();
        if (title && title !== content.title) save({ ...content, title });
      }}
      accessibilityLabel="Title"
      style={styles.title}
    />
  );
}

function IdeaDetails({
  id,
  content,
  onSave,
  onDelete,
}: {
  id: string;
  content: ListItemContent;
  onSave: (content: ListItemContent) => void;
  onDelete: () => void;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { toast } = useToast();
  const tabs = listDetailTabs(content);
  const [tab, setTab] = useState<ListDetailTab>(tabs[0] ?? "notes");

  // Content that would not parse back would leave the idea unopenable, so it is never sent.
  const save = (next: ListItemContent) => {
    if (next === content) return;
    if (parseListItemContent(next)) onSave(next);
    else toast("That change could not be saved.", "error");
  };

  const saveText = (field: TextField, value: string) => {
    const trimmed = value.trim();
    if ((content[field] ?? "") === trimmed) return;
    save({ ...content, [field]: trimmed || undefined });
  };

  const summary = listSourceSummary(content);

  return (
    <SheetScroll>
      <View style={styles.hero}>
        {content.image ? <Image source={{ uri: content.image }} style={styles.picture} accessibilityIgnoresInvertColors /> : null}
        <TitleField content={content} save={save} styles={styles} />
        {summary ? <Text style={styles.meta}>{summary}</Text> : null}
      </View>

      {content.stage === "done" ? (
        <SheetSection title="Rating">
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
        </SheetSection>
      ) : null}

      {tabs.length > 1 ? <ListDetailTabs tabs={tabs} value={tab} onChange={setTab} /> : null}

      {tab === "watch" ? <WhereToWatchTab id={id} content={content} save={save} /> : null}
      {tab === "progress" ? <ProgressTab content={content} save={save} styles={styles} /> : null}
      {tab === "ingredients" ? <IngredientsTab content={content} save={save} /> : null}
      {tab === "steps" ? <StepsTab content={content} save={save} styles={styles} /> : null}
      {tab === "plan" ? <PlanTab content={content} saveText={saveText} /> : null}
      {tab === "notes" ? <NotesTab content={content} save={save} saveText={saveText} styles={styles} /> : null}

      <SheetButton label="Delete idea" variant="destructive" onPress={onDelete} />
    </SheetScroll>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    hero: {
      gap: theme.spacing["1"],
    },
    stepper: {
      flexDirection: "row",
      gap: theme.spacing["1"],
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
    stageButton: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      height: 32,
      maxWidth: 140,
      paddingLeft: theme.spacing["3"],
      paddingRight: 10,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.muted,
    },
    stageDot: {
      width: 7,
      height: 7,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.primaryBase,
    },
  } satisfies Record<string, ViewStyle>;

  const image = {
    picture: {
      width: "100%",
      height: 180,
      borderRadius: theme.borderRadius["2xl"],
      marginBottom: theme.spacing["2"],
    },
  } satisfies Record<string, ImageStyle>;

  const text = {
    title: {
      minHeight: 0,
      paddingHorizontal: 0,
      paddingVertical: theme.spacing["1"],
      fontSize: 22,
      lineHeight: 28,
      fontWeight: "700",
      color: theme.colors.foreground,
    },
    meta: {
      fontSize: 14,
      lineHeight: 19,
      color: theme.colors.mutedForeground,
    },
    stageLabel: {
      flexShrink: 1,
      fontSize: 14,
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
