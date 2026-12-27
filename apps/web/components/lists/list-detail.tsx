"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import {
  CalendarDays,
  ExternalLink,
  Link2,
  ListChecks,
  MapPin,
  Plus,
  Star,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  LIST_BLOCK_LABELS,
  LIST_DATE_PLAN_FIELDS,
  LIST_LINKS_MAX,
  LIST_PLACES_MAX,
  LIST_TODOS_MAX,
  LIST_STAGE_SWITCH_LABELS,
  LIST_STEPS_MAX,
  LIST_STREAMING_SERVICE_LABELS,
  addListIngredient,
  addListPlace,
  addListStep,
  addListTodo,
  getErrorMessage,
  isBoardGameGeekLink,
  isListLink,
  listCountryName,
  listIngredientsToBuy,
  listDetailTabLabel,
  listDetailTabs,
  listLinkHost,
  listNoteWording,
  listOfferedBlocks,
  listOwnSite,
  listOwnSiteUrl,
  listPlanDraft,
  listPlanWording,
  listSectionIcon,
  listSectionOf,
  listShownBlocks,
  listSourceSummary,
  listStreamingServiceUrl,
  listTodosSummary,
  listWhereToWatchRequest,
  newClientEntityId,
  parseListItemContent,
  removeListIngredient,
  removeListLink,
  removeListPlace,
  replaceListPlace,
  removeListStep,
  removeListTodo,
  toggleListIngredient,
  toggleListTodo,
  withListLink,
  withListProgressTotal,
  withListWhere,
  type ListBlock,
  type ListDetailTab,
  type ListIdea,
  type ListItemContent,
  type ListLink,
  type ListPlanDraft,
  type ListSection,
} from "@workspace/calendar-core";
import { useStoredText } from "@workspace/calendar-client/use-lists";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { ShadcnAutocomleteTimePicker } from "@workspace/ui/components/ui/autocompletetimepicker";
import { Button } from "@workspace/ui/components/ui/button";
import { Checkbox } from "@workspace/ui/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@workspace/ui/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/ui/tabs";
import { Textarea } from "@workspace/ui/components/ui/textarea";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";

import { DateChip } from "@/components/event-editor/event-editor-datetime-fields";
import { chipClass } from "@/components/event-editor/event-editor-styles";
import { deleteListIdea, useListPlan, useListWhereToWatch, useListsPreferences, type useListIdeas } from "@/hooks/use-lists";
import { useMediaQuery } from "@/hooks/use-media-query";
import { pickerTimeToWallClock, wallClockToPickerTime } from "@/lib/picker-time";

import { BoardGameGeekCredit } from "./board-game-geek-credit";
import { EpisodeButtons } from "./episode-buttons";
import { ListPicture, UnavailableIdea } from "./list-tile";
import { PlaceField } from "./place-field";
import { SectionGlyph } from "./section-glyph";

type Lists = ReturnType<typeof useListIdeas>;
type TextField = "cost" | "when" | "note";
type Save = (next: ListItemContent) => void;

const FIELD_CLASS =
  "h-9 w-full min-w-0 rounded-[10px] bg-muted px-3 text-[14px] text-foreground placeholder:text-muted-foreground max-md:h-11 max-md:text-base";
const ROW_CLASS = "flex min-h-10 items-center gap-2.5 rounded-xl px-2 -mx-2";
const ICON_BUTTON_CLASS =
  "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11";

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-6 first:mt-0">
      <h3 className="mb-2 flex items-baseline justify-between text-[13.5px] font-medium text-muted-foreground tabular-nums">
        {title}
        {aside ? <span>{aside}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function LinkRow({ link, onRemove }: { link: ListLink; onRemove?: () => void }) {
  const host = listLinkHost(link.url);
  return (
    <li className={ROW_CLASS}>
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ExternalLink aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate text-[14px] font-medium text-foreground">{link.label}</span>
        {host && host !== link.label ? <span className="truncate text-[13px] text-muted-foreground">{host}</span> : null}
      </a>
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={`Remove ${link.label}`} className={ICON_BUTTON_CLASS}>
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </li>
  );
}

function AddLinkForm({ nameId, onAdd }: { nameId: string; onAdd: (link: ListLink) => void }) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = "list-link-error";
  return (
    <form
      className="mt-2 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const link = { label: label.trim(), url: url.trim() };
        if (!link.label || !isListLink(link.url)) {
          setError("Give the link a name and a web address that starts with http or https.");
          return;
        }
        onAdd(link);
        setLabel("");
        setUrl("");
        setError(null);
      }}
    >
      <div className="flex gap-2">
        <input
          id={nameId}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          aria-label="Link name"
          placeholder="Name, like Plex at home"
          maxLength={80}
          className={cn(FIELD_CLASS, "basis-2/5")}
        />
        <input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          aria-label="Link address"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="https://"
          inputMode="url"
          maxLength={2048}
          className={cn(FIELD_CLASS, "basis-3/5")}
        />
      </div>
      {error ? (
        <p id={errorId} className="text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" variant="outline" size="sm" className="self-start">
        <Plus aria-hidden />
        Add a link
      </Button>
    </form>
  );
}

function ProgressStepper({ content, save, onStep }: { content: ListItemContent; save: Save; onStep: (delta: -1 | 1) => void }) {
  const current = content.progress?.current ?? 0;
  const total = content.progress?.total;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span aria-live="polite" className="min-w-14 text-center text-[15px] font-medium tabular-nums">
        {total ? `${current} / ${total}` : current}
      </span>
      <EpisodeButtons content={content} onStep={onStep} />
      <label className="ml-auto flex items-center gap-2 text-[13px] text-muted-foreground">
        Out of
        <input
          type="number"
          min={1}
          max={100000}
          defaultValue={total}
          onBlur={(event) => {
            const value = event.target.value;
            const next = value ? Number.parseInt(value, 10) : undefined;
            const nextTotal = next && next > 0 ? Math.min(next, 100000) : undefined;
            if (nextTotal === total) return;
            save(withListProgressTotal(content, nextTotal));
          }}
          className={cn(FIELD_CLASS, "w-20 tabular-nums")}
        />
      </label>
    </div>
  );
}

const HINT_CLASS = "text-[13.5px] text-muted-foreground";

function Ingredients({ content, save }: { content: ListItemContent; save: Save }) {
  const [name, setName] = useState("");
  const toBuy = listIngredientsToBuy(content);
  return (
    <>
      {content.ingredients.length > 0 ? <p className={cn(HINT_CLASS, "mb-1 tabular-nums")}>{toBuy} to buy</p> : null}
      <ul className="flex flex-col gap-1">
        {content.ingredients.map((ingredient, index) => (
          <li key={ingredient.name} className={ROW_CLASS}>
            <label className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-[14px] max-md:min-h-11", ingredient.have && "text-muted-foreground line-through")}>
              <Checkbox
                checked={ingredient.have}
                onCheckedChange={() => save(toggleListIngredient(content, index))}
              />
              {ingredient.name}
            </label>
            <button
              type="button"
              aria-label={`Remove ${ingredient.name}`}
              onClick={() => save(removeListIngredient(content, index))}
              className={ICON_BUTTON_CLASS}
            >
              <X aria-hidden className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          const next = addListIngredient(content, name);
          if (next !== content) save(next);
          setName("");
        }}
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-label="Add an ingredient"
          placeholder="Add an ingredient"
          maxLength={200}
          className={FIELD_CLASS}
        />
      </form>
    </>
  );
}

function Steps({ content, save }: { content: ListItemContent; save: Save }) {
  const [step, setStep] = useState("");
  return (
    <>
      {content.steps.length === 0 ? <p className={HINT_CLASS}>No steps yet. Recipes you paste bring theirs.</p> : null}
      <ol className="flex flex-col gap-1">
        {content.steps.map((text, index) => (
          <li key={text} className="-mx-2 flex items-start gap-2.5 px-2 py-1.5">
            <span aria-hidden className="w-5 shrink-0 pt-px text-[13.5px] font-medium text-muted-foreground tabular-nums">
              {index + 1}
            </span>
            <p className="min-w-0 flex-1 text-[14px] leading-5 [overflow-wrap:anywhere]">{text}</p>
            <button
              type="button"
              aria-label={`Remove step ${index + 1}`}
              onClick={() => save(removeListStep(content, index))}
              className={cn(ICON_BUTTON_CLASS, "-my-1")}
            >
              <X aria-hidden className="size-4" />
            </button>
          </li>
        ))}
      </ol>
      {content.steps.length < LIST_STEPS_MAX ? (
        <form
          className="mt-2"
          onSubmit={(event) => {
            event.preventDefault();
            const next = addListStep(content, step);
            if (next !== content) save(next);
            setStep("");
          }}
        >
          <input
            value={step}
            onChange={(event) => setStep(event.target.value)}
            aria-label="Add a step"
            placeholder="Add a step"
            maxLength={1000}
            className={FIELD_CLASS}
          />
        </form>
      ) : null}
    </>
  );
}

function OwnSite({ content, site, onOpenSettings }: { content: ListItemContent; site: string | null; onOpenSettings: () => void }) {
  if (site) {
    return (
      <Button asChild className="mt-3 self-start">
        <a href={listOwnSiteUrl(site, content)} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden />
          Watch on {listLinkHost(site) ?? "your site"}
        </a>
      </Button>
    );
  }
  return (
    <>
      <p className={cn(HINT_CLASS, "mt-3")}>
        Add your {content.anime ? "anime" : "film and series"} site in Lists settings to open it from here.
      </p>
      <Button variant="outline" size="sm" className="mt-2 self-start" onClick={onOpenSettings}>
        Lists settings
      </Button>
    </>
  );
}

function WhereToWatch({
  idea,
  content,
  save,
  onOpenSettings,
}: {
  idea: ListIdea;
  content: ListItemContent;
  save: Save;
  onOpenSettings: () => void;
}) {
  const { preferences } = useListsPreferences();
  const request = listWhereToWatchRequest(content, preferences);
  const services = useListWhereToWatch(idea.id, request);
  const country = listCountryName(preferences.country);
  const site = listOwnSite(content, preferences);

  let answer: ReactNode;
  if (!request) {
    answer = (
      <>
        <p className={HINT_CLASS}>Choose your country in Lists settings to see whether Netflix, Prime Video or Crunchyroll has it.</p>
        <Button variant="outline" size="sm" className="mt-2 self-start" onClick={onOpenSettings}>
          Lists settings
        </Button>
      </>
    );
  } else if (services.isPending) {
    answer = <p role="status" className={HINT_CLASS}>Checking Netflix, Prime Video and Crunchyroll…</p>;
  } else if (services.isSuccess && services.data.length > 0) {
    answer = (
      <ul className="flex flex-col gap-1">
        {services.data.map((service) => (
          <LinkRow
            key={service}
            link={{ label: LIST_STREAMING_SERVICE_LABELS[service], url: listStreamingServiceUrl(service, content) }}
          />
        ))}
      </ul>
    );
  } else {
    answer = (
      <>
        <p className={HINT_CLASS}>
          {services.isError
            ? getErrorMessage(services.error, "Where it streams could not be checked.")
            : `Not on Netflix, Prime Video or Crunchyroll in ${country ?? "your country"}.`}
        </p>
        <OwnSite content={content} site={site} onOpenSettings={onOpenSettings} />
      </>
    );
  }

  return (
    <div className="flex flex-col">
      {answer}
      <label className="mt-4 flex min-h-10 cursor-pointer items-center gap-2.5 text-[14px]">
        <Checkbox checked={content.anime ?? false} onCheckedChange={(checked) => save({ ...content, anime: checked === true })} />
        Anime
      </label>
      {request ? (
        <p className="mt-2 text-[12.5px] text-muted-foreground">
          Checked for {country} with JustWatch.
        </p>
      ) : null}
    </div>
  );
}

const BLOCK_ICONS: Record<ListBlock, LucideIcon> = {
  places: MapPin,
  todos: ListChecks,
  links: Link2,
  when: CalendarDays,
  budget: Wallet,
};

/** One line that adds what is typed into it with Enter, then empties. */
function EntryField({
  id,
  label,
  placeholder,
  maxLength,
  onAdd,
}: {
  id: string;
  label: string;
  placeholder: string;
  maxLength: number;
  onAdd: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <input
      id={id}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !value.trim()) return;
        onAdd(value);
        setValue("");
      }}
      aria-label={label}
      placeholder={placeholder}
      maxLength={maxLength}
      className={cn(FIELD_CLASS, "mt-2")}
    />
  );
}

type BlockProps = { content: ListItemContent; save: Save; inputId: string };

function PlacesBlock({ content, save, inputId }: BlockProps) {
  const places = content.places ?? [];
  return (
    <Section title="Places" aside={places.length || undefined}>
      <ul className="flex flex-col gap-2">
        {places.map((place, index) => (
          <li key={`${place.name}, ${place.area ?? ""}`}>
            <PlaceField
              label="Place"
              place={place}
              onPick={(next) => save(replaceListPlace(content, index, next))}
              onClear={() => save(removeListPlace(content, index))}
            />
          </li>
        ))}
      </ul>
      {places.length < LIST_PLACES_MAX ? (
        <div className="mt-2 flex">
          <PlaceField id={inputId} label="Add a place" onPick={(place) => save(addListPlace(content, place))} />
        </div>
      ) : null}
    </Section>
  );
}

function TodosBlock({ content, save, inputId }: BlockProps) {
  const todos = content.todos ?? [];
  return (
    <Section title="To do" aside={todos.length > 0 ? listTodosSummary(content) : undefined}>
      <ul className="flex flex-col gap-1">
        {todos.map((todo, index) => (
          <li key={todo.text} className={ROW_CLASS}>
            <label className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1 text-[14px] [overflow-wrap:anywhere] max-md:min-h-11", todo.done && "text-muted-foreground line-through")}>
              <Checkbox checked={todo.done} onCheckedChange={() => save(toggleListTodo(content, index))} />
              {todo.text}
            </label>
            <button type="button" aria-label={`Remove ${todo.text}`} onClick={() => save(removeListTodo(content, index))} className={ICON_BUTTON_CLASS}>
              <X aria-hidden className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      {todos.length < LIST_TODOS_MAX ? (
        <EntryField
          id={inputId}
          label="Add something to do"
          placeholder="Add something to do"
          maxLength={300}
          onAdd={(value) => save(addListTodo(content, value))}
        />
      ) : null}
    </Section>
  );
}

function LinksBlock({ content, save, inputId }: BlockProps) {
  const source = content.source;
  return (
    <Section title="Links">
      <ul className="flex flex-col gap-1">
        {source ? <LinkRow link={{ label: source.site ?? listLinkHost(source.url) ?? "Source", url: source.url }} /> : null}
        {content.links.map((link, index) => (
          <LinkRow key={link.url} link={link} onRemove={() => save(removeListLink(content, index))} />
        ))}
      </ul>
      {content.links.length < LIST_LINKS_MAX ? (
        <AddLinkForm nameId={inputId} onAdd={(link) => save(withListLink(content, link))} />
      ) : null}
    </Section>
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
  inputId,
}: {
  title: string;
  field: "when" | "cost";
  placeholder: string;
  maxLength: number;
  content: ListItemContent;
  saveText: (field: TextField, value: string) => void;
  inputId: string;
}) {
  return (
    <Section title={title}>
      <input
        key={`${field}:${content[field] ?? ""}`}
        id={inputId}
        defaultValue={content[field] ?? ""}
        aria-label={title}
        placeholder={placeholder}
        maxLength={maxLength}
        onBlur={(event) => saveText(field, event.target.value)}
        className={FIELD_CLASS}
      />
    </Section>
  );
}

function NoteBlock({
  block,
  content,
  save,
  saveText,
  inputId,
}: BlockProps & { block: ListBlock; saveText: (field: TextField, value: string) => void }) {
  switch (block) {
    case "places":
      return <PlacesBlock content={content} save={save} inputId={inputId} />;
    case "todos":
      return <TodosBlock content={content} save={save} inputId={inputId} />;
    case "links":
      return <LinksBlock content={content} save={save} inputId={inputId} />;
    case "when":
      return (
        <LineBlock title="When" field="when" placeholder="Like 3–17 April, or next spring" maxLength={80} content={content} saveText={saveText} inputId={inputId} />
      );
    case "budget":
      return (
        <LineBlock title="Budget" field="cost" placeholder="Like €3,000 for two" maxLength={40} content={content} saveText={saveText} inputId={inputId} />
      );
  }
}

/** The note and the blocks an idea holds; Add brings in the rest, each showing for as long as it holds something. */
function NotesTab({
  content,
  save,
  saveText,
}: {
  content: ListItemContent;
  save: Save;
  saveText: (field: TextField, value: string) => void;
}) {
  const baseId = useId();
  const [added, setAdded] = useState<ListBlock[]>([]);
  const picked = useRef<ListBlock | null>(null);
  const shown = listShownBlocks(content, added);
  const offered = listOfferedBlocks(content, shown);
  const inputId = (block: ListBlock) => `${baseId}-${block}`;
  const wording = listNoteWording(content.kind);
  const note = useStoredText(content.note ?? "", (text) => saveText("note", text));
  return (
    <div className="flex flex-col">
      {shown.map((block) => (
        <NoteBlock key={block} block={block} content={content} save={save} saveText={saveText} inputId={inputId(block)} />
      ))}
      <Section title={wording.label}>
        <Textarea
          value={note.text}
          onChange={(event) => note.change(event.target.value)}
          aria-label={wording.label}
          maxLength={4000}
          placeholder={wording.placeholder}
          onBlur={note.leave}
          className="text-[14px]"
        />
      </Section>
      {offered.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm" className="mt-4 self-start">
              <Plus aria-hidden />
              Add
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-72"
            onCloseAutoFocus={(event) => {
              const block = picked.current;
              if (!block) return;
              // The chosen block's field takes focus instead of the Add button.
              event.preventDefault();
              picked.current = null;
              document.getElementById(inputId(block))?.focus();
            }}
          >
            {offered.map((block) => {
              const Icon = BLOCK_ICONS[block];
              return (
                <DropdownMenuItem
                  key={block}
                  onSelect={() => {
                    picked.current = block;
                    setAdded([...added, block]);
                  }}
                  className="gap-3 py-2"
                >
                  <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-[14px] font-medium">{LIST_BLOCK_LABELS[block].label}</span>
                    <span className="text-[12.5px] text-muted-foreground">{LIST_BLOCK_LABELS[block].detail}</span>
                  </span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function sameDraft(a: ListPlanDraft, b: ListPlanDraft): boolean {
  return a.day.getTime() === b.day.getTime() && a.start === b.start && a.end === b.end;
}

/** A date's day, picked with the event editor's date and time fields; adding it puts it in the calendar, and the other member's too on a shared list. */
function PlanWhen({ idea, content }: { idea: ListIdea; content: ListItemContent }) {
  const { plan, shared, timezone, timeFormat, weekStartsOn } = useListPlan(idea);
  const wording = listPlanWording(shared);
  const desktop = useMediaQuery("(min-width: 768px)");
  const labelId = useId();
  const [draft, setDraft] = useState(() => listPlanDraft(content.planned, timezone));
  const [dayOpen, setDayOpen] = useState(false);
  const planned = content.planned;
  const changed = !planned || !sameDraft(draft, listPlanDraft(planned, timezone));
  const save = (next: ListPlanDraft | null) =>
    plan.mutate({ id: idea.id, content, draft: next, plan: planned?.id ?? newClientEntityId() });
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1">
      <span id={labelId} className="text-[13px] text-muted-foreground">
        When
      </span>
      <div className="flex flex-wrap items-center gap-1">
        <DateChip
          align="start"
          desktop={desktop}
          label="Day"
          open={dayOpen}
          onOpenChange={setDayOpen}
          value={draft.day}
          weekStartsOn={weekStartsOn}
          onSelect={(day) => {
            setDraft({ ...draft, day });
            setDayOpen(false);
          }}
        />
        <ShadcnAutocomleteTimePicker
          inline
          label="Start time"
          value={wallClockToPickerTime(draft.start)}
          onChange={(time) => setDraft({ ...draft, start: pickerTimeToWallClock(time) })}
          timeFormat={timeFormat}
          className={chipClass(desktop)}
        />
        <span aria-hidden className="px-0.5 text-sm text-muted-foreground">
          –
        </span>
        <ShadcnAutocomleteTimePicker
          inline
          label="End time"
          value={wallClockToPickerTime(draft.end)}
          onChange={(time) => setDraft({ ...draft, end: pickerTimeToWallClock(time) })}
          timeFormat={timeFormat}
          className={chipClass(desktop)}
        />
      </div>
      <p className="text-[12.5px] text-muted-foreground">
        {planned ? wording.plannedHint : wording.hint}
      </p>
      {changed || planned ? (
        <div className="mt-1 flex flex-wrap gap-2">
          {changed ? (
            <Button size="sm" onClick={() => save(draft)}>
              <CalendarDays aria-hidden />
              {planned ? "Save" : wording.add}
            </Button>
          ) : null}
          {planned ? (
            <Button size="sm" variant="ghost" onClick={() => save(null)}>
              {wording.remove}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A date's plan under its title: its day, which puts it in the calendar, then where, picked from Apple Maps, and what it costs. */
function DatePlan({
  idea,
  content,
  save,
  saveText,
}: {
  idea: ListIdea;
  content: ListItemContent;
  save: Save;
  saveText: (field: TextField, value: string) => void;
}) {
  const place = content.place;
  return (
    <div className="mt-4 flex flex-col gap-3">
      <PlanWhen key={`${content.planned?.start ?? ""}-${content.planned?.end ?? ""}`} idea={idea} content={content} />
      <div className="flex flex-col gap-1 text-[13px] text-muted-foreground">
        <span>Where</span>
        <PlaceField
          label="Where"
          place={place}
          onPick={(next) => save(withListWhere(content, next))}
          onClear={() => save(withListWhere(content, null))}
        />
      </div>
      {LIST_DATE_PLAN_FIELDS.map((row) => (
        <label key={row.field} className="flex flex-col gap-1 text-[13px] text-muted-foreground">
          {row.label}
          <input
            key={`${row.field}:${content[row.field] ?? ""}`}
            defaultValue={content[row.field] ?? ""}
            placeholder={row.placeholder}
            maxLength={row.maxLength}
            onBlur={(event) => saveText(row.field, event.target.value)}
            className={FIELD_CLASS}
          />
        </label>
      ))}
    </div>
  );
}

function RatingPicker({ content, save }: { content: ListItemContent; save: Save }) {
  return (
    <Section title="How was it?">
      <div role="group" aria-label="Rating" className="flex gap-1">
        {[1, 2, 3, 4, 5].map((stars) => (
          <button
            key={stars}
            type="button"
            aria-pressed={content.rating === stars}
            aria-label={stars === 1 ? "1 star" : `${stars} stars`}
            onClick={() => save({ ...content, rating: content.rating === stars ? undefined : stars })}
            className={cn(ICON_BUTTON_CLASS, "size-10 text-foreground")}
          >
            <Star aria-hidden className={cn("size-5", (content.rating ?? 0) >= stars && "fill-current")} />
          </button>
        ))}
      </div>
    </Section>
  );
}

/** The title as a heading that is edited in place: it wraps, Enter finishes, and the focus ring keeps room around the text. */
function TitleInput({ content, save }: { content: ListItemContent; save: Save }) {
  return (
    <textarea
      defaultValue={content.title}
      aria-label="Title"
      data-large-text
      rows={1}
      maxLength={300}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      onBlur={(event) => {
        const title = event.target.value.replace(/\s+/g, " ").trim();
        if (!title) event.target.value = content.title;
        else if (title !== content.title) save({ ...content, title });
      }}
      className="-mx-2 mt-4 field-sizing-content w-[calc(100%+1rem)] resize-none rounded-[10px] border-transparent bg-transparent px-2 py-1 text-[22px] leading-7 font-[650] text-foreground transition-colors hover:bg-hover/60 focus:bg-transparent"
    />
  );
}

function TabPanel({
  tab,
  idea,
  content,
  save,
  saveText,
  onStep,
  onOpenSettings,
}: {
  tab: ListDetailTab;
  idea: ListIdea;
  content: ListItemContent;
  save: Save;
  onStep: (delta: -1 | 1) => void;
  saveText: (field: TextField, value: string) => void;
  onOpenSettings: () => void;
}) {
  switch (tab) {
    case "watch":
      return <WhereToWatch idea={idea} content={content} save={save} onOpenSettings={onOpenSettings} />;
    case "progress":
      return <ProgressStepper key={`progress:${content.progress?.total ?? ""}`} content={content} save={save} onStep={onStep} />;
    case "ingredients":
      return <Ingredients content={content} save={save} />;
    case "steps":
      return <Steps content={content} save={save} />;
    case "notes":
      return <NotesTab content={content} save={save} saveText={saveText} />;
  }
}

/** One idea, opened: where it stands and its rating, then a tab for each part of its kind; its stage changes by dragging its tile. */
export function ListDetail({
  idea,
  lists,
  sections,
  onClose,
  onOpenSettings,
}: {
  idea: ListIdea;
  lists: Lists;
  sections: readonly ListSection[];
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const content = idea.content;
  const section = content ? listSectionOf(sections, content.kind) : null;

  function remove() {
    deleteListIdea(lists, idea);
    onClose();
  }

  const header = (
    <div className="flex items-center justify-between gap-3">
      <button type="button" onClick={onClose} aria-label="Close idea" className={ICON_BUTTON_CLASS}>
        <X aria-hidden className="size-[18px]" />
      </button>
      {content && section ? (
        <p className="flex min-w-0 items-center gap-2.5 text-[13.5px]">
          <span
            style={getEventColorStyles(section.color)}
            className="event-chip flex h-6 min-w-0 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-[12.5px] font-medium"
          >
            <SectionGlyph icon={listSectionIcon(section)} aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{section.label}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 font-medium">
            <span aria-hidden className="size-1.5 rounded-full bg-accent" />
            <span className="sr-only">Stage: </span>
            {LIST_STAGE_SWITCH_LABELS[content.stage]}
          </span>
        </p>
      ) : null}
    </div>
  );

  if (!content) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <UnavailableIdea className="text-[14px] text-muted-foreground" />
        <Button variant="outline" className="self-start" onClick={remove}>
          Delete idea
        </Button>
      </div>
    );
  }

  function save(next: ListItemContent) {
    if (next === content) return;
    const parsed = parseListItemContent(next);
    if (!parsed) {
      toast.error("That change could not be saved.");
      return;
    }
    lists.update.mutate({ id: idea.id, content: parsed });
  }

  function saveText(field: TextField, value: string) {
    if (!content) return;
    const trimmed = value.trim();
    if ((content[field] ?? "") === trimmed) return;
    save({ ...content, [field]: trimmed || undefined });
  }

  const summary = listSourceSummary(content);
  const tabs = listDetailTabs(content);
  const panel = (tab: ListDetailTab) => (
    <TabPanel
      tab={tab}
      idea={idea}
      content={content}
      save={save}
      saveText={saveText}
      onStep={(delta) => lists.stepEpisode(idea.id, delta)}
      onOpenSettings={onOpenSettings}
    />
  );

  return (
    <div className="flex flex-col">
      {header}
      {content.image ? <ListPicture src={content.image} className="mt-2 aspect-[16/10] w-full max-w-md rounded-2xl" /> : null}
      <TitleInput key={`title:${content.title}`} content={content} save={save} />
      {summary ? <p className="mt-1 text-[13.5px] text-muted-foreground">{summary}</p> : null}
      {content.kind === "date" ? <DatePlan idea={idea} content={content} save={save} saveText={saveText} /> : null}

      {content.stage === "done" ? <RatingPicker content={content} save={save} /> : null}

      {tabs.length > 1 ? (
        <Tabs defaultValue={tabs.includes("progress") ? "progress" : tabs[0]} className="mt-6">
          <TabsList aria-label="Idea details" className="-mr-3 -ml-2">
            {tabs.map((tab) => (
              <TabsTrigger key={tab} value={tab} className="px-2">
                {listDetailTabLabel(content.kind, tab)}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map((tab) => (
            <TabsContent key={tab} value={tab} className="mt-4">
              {panel(tab)}
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        tabs.map((tab) => (
          <div key={tab} className="mt-6">
            {panel(tab)}
          </div>
        ))
      )}

      {content.source && isBoardGameGeekLink(content.source.url) ? (
        <BoardGameGeekCredit href={content.source.url} className="mt-6" />
      ) : null}

      <Button variant="ghost" className="mt-6 self-start text-destructive hover:text-destructive" onClick={remove}>
        Delete idea
      </Button>
    </div>
  );
}
