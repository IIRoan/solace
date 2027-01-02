import { useEffect, useState } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient, type Mutation, type QueryClient } from "@tanstack/react-query";
import {
  CALENDARS_QUERY_KEY,
  EVENTS_QUERY_KEY,
  LISTS_ACCESS_QUERY_KEY,
  LIST_CAT_ANY,
  LIST_CAT_MOVES,
  LIST_EPISODE_MUTATION_KEY,
  LIST_IDEAS_QUERY_KEY,
  LIST_PICTURES_VERSION,
  LIST_SEARCH_SOURCES,
  LIST_STAGE_LABELS,
  LIST_WRITE_MUTATION_KEY,
  dealListCat,
  getErrorMessage,
  isApiError,
  listCatChoices,
  listCatPool,
  listContentFromPreview,
  listContentFromSearchResult,
  listContentFromTitle,
  listCountsEpisodes,
  listDateEventChanges,
  listDateShared,
  listPlanWording,
  listPlanCalendarId,
  listPlanEvent,
  listPlanRange,
  listPlaceMapCentre,
  listPlaceMapQueryKey,
  listPlaceSearchQuery,
  listPlaceSearchQueryKey,
  listSearchQuery,
  listSearchQueryKey,
  listWhereToWatchQueryKey,
  listShareInviteQueryKey,
  listTitleFits,
  listSectionOf,
  listSharePartner,
  listWriteShare,
  mergeListSearchAnswers,
  parseListInvite,
  newClientEntityId,
  resolveListSections,
  withListPlanned,
  withListProgressCurrent,
  withListStage,
  type Calendar,
  type ListBoard,
  type ListCatWish,
  type ListDateEvents,
  type ListIdea,
  type ListItemContent,
  type ListMapColorScheme,
  type ListLinkPreview,
  type ListPlanDraft,
  type ListPlanned,
  type ListSearchResult,
  type ListSearchSource,
  type ListSection,
  type ListShareInviteView,
  type ListShareView,
  type ListWhereToWatchRequest,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";
import { invalidateEventTrash } from "./event-trash-query-options";
import type { SealedListStore } from "./sealed-list-store";

export type { SealedListStore } from "./sealed-list-store";

export type ListsApi = Pick<
  CalendarApiService,
  | "getListsAccess"
  | "getCalendars"
  | "createEvent"
  | "listDateEventId"
  | "updateEvent"
  | "deleteEvent"
  | "listListIdeas"
  | "createListIdea"
  | "updateListIdea"
  | "deleteListIdea"
  | "previewListLink"
  | "listWhereToWatch"
  | "searchListTitles"
  | "searchListPlaces"
  | "getListPlaceMap"
  | "createListShare"
  | "createListShareInvite"
  | "openListShareInvite"
  | "joinListShare"
  | "endListShare"
  | "saveListSections"
  | "getUserSettings"
  | "updateUserSettings"
>;

/** What differs per app: its API instance, its toasts (with Undo when `undo` is given), re-reading its settings and where it keeps sealed ideas between launches. */
export type ListsPlatform = {
  api: ListsApi;
  notify: (message: string, kind: "success" | "error", undo?: () => void) => void;
  refreshSettings: () => void;
  sealedStore?: SealedListStore;
};

const SEARCH_DELAY_MS = 300;
/** Longer for titles, because each search asks five sites that limit how often Solace may ask. */
const TITLE_SEARCH_DELAY_MS = 500;

export type ListIdeaChange = { id: string; content: ListItemContent };

/** What a write still on its way makes of the ideas; the cache itself holds only what the server confirmed. */
type PendingWrite = { show: (ideas: ListIdea[]) => ListIdea[] };
const pendingWrites = { mutationKey: LIST_WRITE_MUTATION_KEY, status: "pending" } as const;

/** A shared board is asked again this often, so the other account's changes arrive while it is open. */
const SHARED_REFRESH_MS = 30_000;

/** List writes run one at a time, so quick taps on one idea reach the server in order. */
const LIST_WRITES = { id: "list-ideas" };

/** False until the API says this account may use Lists; `enabled` waits for a signed-in, unlocked session. */
export function useListsAccess(api: Pick<ListsApi, "getListsAccess">, enabled: boolean) {
  return useQuery({
    queryKey: LISTS_ACCESS_QUERY_KEY,
    queryFn: () => api.getListsAccess(),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** The services carrying a watch idea where the account is; idle until Lists settings name a country. */
export function useListWhereToWatch(
  api: Pick<ListsApi, "listWhereToWatch">,
  ideaId: string,
  request: ListWhereToWatchRequest | null,
) {
  return useQuery({
    queryKey: listWhereToWatchQueryKey(ideaId, request),
    queryFn: () => (request ? api.listWhereToWatch(request) : Promise.resolve([])),
    enabled: request !== null,
    staleTime: 60 * 60_000,
    retry: false,
  });
}

/** One site's titles; its last answer stays until it answers the newer query. */
function useSiteSearch(api: Pick<ListsApi, "searchListTitles">, query: string | null, source: ListSearchSource) {
  const lookup = useOpaqueLookup(query);
  const search = useQuery({
    queryKey: listSearchQueryKey(lookup, source),
    // The signal drops a search the typing went past, so the API stops asking the site.
    queryFn: ({ signal }) => (query ? api.searchListTitles(query, source, signal) : Promise.resolve([])),
    enabled: query !== null,
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { source, search };
}

/** `value` once it has stayed the same for a moment, so typing asks once it pauses. */
function useSettled<T>(value: T, delay = SEARCH_DELAY_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** Titles matching what is typed, asked once typing pauses and shown as each site answers, the section in view's `kind` first; `message` says why there are none. */
export function useListSearch(api: Pick<ListsApi, "searchListTitles">, text: string, kind: string | null) {
  const typed = listSearchQuery(text);
  const query = useSettled(typed, TITLE_SEARCH_DELAY_MS);
  // One hook per site, not useQueries, so each keeps its placeholder when the query changes.
  const answers = [
    useSiteSearch(api, query, LIST_SEARCH_SOURCES[0]),
    useSiteSearch(api, query, LIST_SEARCH_SOURCES[1]),
    useSiteSearch(api, query, LIST_SEARCH_SOURCES[2]),
    useSiteSearch(api, query, LIST_SEARCH_SOURCES[3]),
    useSiteSearch(api, query, LIST_SEARCH_SOURCES[4]),
  ];
  const settled = typed === query;
  const searching = typed !== null && (!settled || answers.some(({ search }) => search.isFetching || search.isPlaceholderData));
  const arrived = [...answers]
    .sort((a, b) => a.search.dataUpdatedAt - b.search.dataUpdatedAt)
    .map(({ source, search }) => {
      const titles = search.data ?? [];
      const current = settled && !search.isPlaceholderData;
      return { source, results: current ? titles : titles.filter((result) => listTitleFits(text, result.title)) };
    });
  const results = typed === null ? [] : mergeListSearchAnswers(typed, arrived, kind);
  let message: string | null = null;
  if (typed !== null && !searching && results.length === 0) {
    message = answers.every(({ search }) => search.isError)
      ? "Search is not available right now."
      : answers.some(({ search }) => search.isError)
        ? "Nothing matches so far, but not every site answered."
        : "No shows, anime or games match.";
  }
  return { results, searching, message };
}

/** Places Apple Maps suggests for what is typed, asked once typing pauses; `near` names the city they are measured from, `message` says why there are none. */
export function useListPlaceSearch(api: Pick<ListsApi, "searchListPlaces">, text: string) {
  const typed = listPlaceSearchQuery(text);
  const query = useSettled(typed);
  const lookup = useOpaqueLookup(query);
  const search = useQuery({
    queryKey: listPlaceSearchQueryKey(lookup),
    queryFn: () => (query ? api.searchListPlaces(query) : Promise.resolve({ results: [], near: null })),
    enabled: query !== null,
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const searching = typed !== null && (typed !== query || search.isFetching);
  const results = typed === null ? [] : (search.data?.results ?? []);
  let message: string | null = null;
  if (typed !== null && !searching && results.length === 0) {
    message = search.isError ? getErrorMessage(search.error, "Place search is not available right now.") : "No places match.";
  }
  return { results, near: search.data?.near ?? null, searching, message };
}

/** Apple's map around the place shown beside the results, asked once the highlight rests on it; `failed` when there is none to show. */
export function useListPlaceMap(
  api: Pick<ListsApi, "getListPlaceMap">,
  place: { latitude: number; longitude: number } | null,
  scheme: ListMapColorScheme,
) {
  const centre = useSettled(place ? listPlaceMapCentre(place) : null);
  const lookup = useOpaqueLookup(centre);
  const map = useQuery({
    queryKey: listPlaceMapQueryKey(lookup, scheme),
    queryFn: () => {
      const [latitude = 0, longitude = 0] = (centre ?? "").split(",").map(Number);
      return api.getListPlaceMap({ latitude, longitude, colorScheme: scheme });
    },
    enabled: centre !== null,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
  const current = place !== null && centre === listPlaceMapCentre(place);
  return { image: current ? (map.data ?? null) : null, failed: current && map.isError };
}

function pendingWrite(mutation: Mutation): PendingWrite | undefined {
  return mutation.state.context as PendingWrite | undefined;
}

/** Every write still on its way over the confirmed ideas, in the order they were made, so an earlier answer never hides a later change. */
function withPendingWrites(ideas: ListIdea[], pending: readonly (PendingWrite | undefined)[]): ListIdea[] {
  return pending.reduce((shown, write) => write?.show(shown) ?? shown, ideas);
}

function showContent(id: string, change: (content: ListItemContent) => ListItemContent): PendingWrite {
  return {
    show: (ideas) => ideas.map((idea) => (idea.id === id && idea.content ? { ...idea, content: change(idea.content) } : idea)),
  };
}

/** The board falls back to what the server confirmed as the write settles; reading it again brings a change made elsewhere. */
function writeFailed(platform: ListsPlatform, queryClient: QueryClient, error: unknown, fallback: string) {
  platform.notify(getErrorMessage(error, fallback), "error");
  queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true }).catch(() => undefined);
}

/** Each input gets an opaque lookup id for this mounted session; private input stays out of the query keys. */
function useOpaqueLookup(value: string | null): string {
  const [ids] = useState(() => new Map<string | null, string>());
  return lookupId(ids, value);
}

/** Takes the input, because React Compiler keeps the result of a call without arguments for every later one. */
function lookupId(ids: Map<string | null, string>, value: string | null): string {
  const id = ids.get(value) ?? newClientEntityId();
  ids.set(value, id);
  return id;
}

/** Upserts, since a refresh that ran while the write was on its way may not have it yet. */
function storeIdea(queryClient: QueryClient, idea: ListIdea) {
  queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) => {
    if (!board) return board;
    const known = board.ideas.some((cached) => cached.id === idea.id);
    const ideas = known ? board.ideas.map((cached) => (cached.id === idea.id ? idea : cached)) : [...board.ideas, idea];
    return { ...board, ideas };
  });
  rereadBoard(queryClient);
}

/** A read under way since before a write was answered may bring back what it replaced, so it starts over. */
function rereadBoard(queryClient: QueryClient) {
  const filter = { queryKey: LIST_IDEAS_QUERY_KEY, exact: true };
  if (queryClient.isFetching(filter)) queryClient.invalidateQueries(filter).catch(() => undefined);
}

function cachedBoard(queryClient: QueryClient): ListBoard | undefined {
  return queryClient.getQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY);
}

/** Where an edited idea is sealed: its shared list while that is open here, else the account key. */
function editShare(board: ListBoard | undefined, id: string) {
  const shareId = board?.ideas.find((idea) => idea.id === id)?.shareId ?? null;
  if (shareId === null) return null;
  const share = listWriteShare(board?.share ?? null);
  if (share?.id !== shareId) throw new Error("This shared list has ended.");
  return share;
}

function ideaVersion(board: ListBoard | undefined, id: string): Date {
  const idea = board?.ideas.find((item) => item.id === id);
  if (!idea) throw new Error("Reload this idea before saving it.");
  return idea.updatedAt;
}

function boardQuery(platform: ListsPlatform, queryClient: QueryClient, enabled: boolean) {
  return {
    queryKey: LIST_IDEAS_QUERY_KEY,
    queryFn: async () => {
      const board = await platform.api.listListIdeas(cachedBoard(queryClient), platform.sealedStore);
      // Leaving an ended shared list moved its sections into the account's settings.
      if (board.leftShare) platform.refreshSettings();
      return board;
    },
    enabled,
    refetchInterval: (query: { state: { data?: ListBoard } }) => (query.state.data?.share ? SHARED_REFRESH_MS : false),
  };
}

type EpisodeChange = { id: string; current: number };
const pendingEpisodes = { mutationKey: LIST_EPISODE_MUTATION_KEY, status: "pending" } as const;

function pendingEpisode(queryClient: QueryClient, id: string) {
  const writes = queryClient.getMutationCache().findAll(pendingEpisodes);
  for (let i = writes.length - 1; i >= 0; i--) {
    const change = writes[i]?.state.variables as EpisodeChange | undefined;
    if (change?.id === id) return change;
  }
  return undefined;
}

/** Keep the requested count visible across saves and board refreshes without changing the last confirmed version. */
function useEpisodeProgress(platform: ListsPlatform, queryClient: QueryClient) {
  const pending = useMutationState({
    filters: pendingEpisodes,
    select: (mutation) => mutation.state.variables as EpisodeChange,
  });
  const { mutate } = useMutation({
    mutationKey: LIST_EPISODE_MUTATION_KEY,
    scope: LIST_WRITES,
    onMutate: () => queryClient.cancelQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true }),
    mutationFn: async (change: EpisodeChange) => {
      const { id, current } = change;
      // Only the latest queued count needs to seal and upload the whole idea, including its picture.
      if (pendingEpisode(queryClient, id) !== change) return null;
      const board = cachedBoard(queryClient);
      const idea = board?.ideas.find((item) => item.id === id);
      if (!idea?.content || !listCountsEpisodes(idea.content)) return null;
      const content = withListProgressCurrent(idea.content, current);
      if (content.progress.current === (idea.content.progress?.current ?? 0)) return null;
      return platform.api.updateListIdea(id, content, editShare(board, id), idea.updatedAt);
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      await queryClient.cancelQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
      // A stage change, rename or removal may already be visible while this save finishes.
      queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) => {
        if (!board) return board;
        const ideas = board.ideas.map((idea) => {
          if (idea.id !== saved.id || !idea.content || idea.updatedAt > saved.updatedAt) return idea;
          const content = withListProgressCurrent(idea.content, saved.content?.progress?.current ?? 0);
          return { ...idea, content, updatedAt: saved.updatedAt };
        });
        return { ...board, ideas };
      });
    },
    onError: (error) => {
      platform.notify(getErrorMessage(error, "Episode progress could not be saved."), "error");
      return queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
    },
  });

  const stepEpisode = (id: string, delta: -1 | 1) => {
    const writes = queryClient.getMutationCache().findAll(pendingWrites).map(pendingWrite);
    const content = withPendingWrites(cachedBoard(queryClient)?.ideas ?? [], writes).find((item) => item.id === id)?.content;
    if (!content || !listCountsEpisodes(content)) return;
    // A second tap can land before React renders the first one.
    const previous = pendingEpisode(queryClient, id)?.current ?? content.progress?.current ?? 0;
    const { current } = withListProgressCurrent(content, previous + delta).progress;
    if (current !== previous) mutate({ id, current });
  };

  const withEpisodes = (ideas: ListIdea[]) => {
    if (!pending.length) return ideas;
    const counts = new Map(pending.map(({ id, current }) => [id, current]));
    return ideas.map((idea) => {
      const current = counts.get(idea.id);
      if (current === undefined || !idea.content || !listCountsEpisodes(idea.content)) return idea;
      return { ...idea, content: withListProgressCurrent(idea.content, current) };
    });
  };
  return { withEpisodes, stepEpisode };
}

/** A field showing the stored text, also when it changes elsewhere, until someone types in it; leaving it saves only what was typed. */
export function useStoredText(stored: string, save: (text: string) => void) {
  const [draft, setDraft] = useState<{ text: string; savedOver?: string } | null>(null);
  // Saved text stays shown until the stored text changes, so the old one never flashes back.
  const typed = draft && (draft.savedOver === undefined || draft.savedOver === stored) ? draft.text : null;
  return {
    text: typed ?? stored,
    change: (text: string) => setDraft({ text }),
    leave: () => {
      if (typed === null) return;
      setDraft({ text: typed, savedOver: stored });
      save(typed);
    },
  };
}

/** The board's ideas with optimistic writes; a failed write drops out and reloads the list. */
export function useListIdeas(platform: ListsPlatform, enabled: boolean) {
  const queryClient = useQueryClient();
  const { withEpisodes, stepEpisode } = useEpisodeProgress(platform, queryClient);
  const pending = useMutationState({ filters: pendingWrites, select: pendingWrite });
  const select = (board: ListBoard) => withEpisodes(withPendingWrites(board.ideas, pending));
  const ideas = useQuery({ ...boardQuery(platform, queryClient, enabled), select });
  const share = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.share });

  const create = useMutation({
    mutationKey: LIST_WRITE_MUTATION_KEY,
    scope: LIST_WRITES,
    mutationFn: ({ id, content }: ListIdeaChange) =>
      platform.api.createListIdea(id, content, listWriteShare(cachedBoard(queryClient)?.share ?? null)),
    onMutate: ({ id, content }): PendingWrite => {
      const shareId = listWriteShare(cachedBoard(queryClient)?.share ?? null)?.id ?? null;
      const idea = { id, shareId, content, createdAt: new Date(), updatedAt: new Date() };
      return { show: (known) => (known.some((other) => other.id === id) ? known : [...known, idea]) };
    },
    onSuccess: (idea) => storeIdea(queryClient, idea),
    onError: (error) => writeFailed(platform, queryClient, error, "Failed to save the idea"),
  });

  const update = useMutation({
    mutationKey: LIST_WRITE_MUTATION_KEY,
    scope: LIST_WRITES,
    mutationFn: ({ id, content }: ListIdeaChange) =>
      platform.api.updateListIdea(id, content, editShare(cachedBoard(queryClient), id), ideaVersion(cachedBoard(queryClient), id)),
    onMutate: ({ id, content }) => showContent(id, () => content),
    onSuccess: (idea) => storeIdea(queryClient, idea),
    onError: (error) => writeFailed(platform, queryClient, error, "Failed to save the idea"),
  });

  const remove = useMutation({
    mutationKey: LIST_WRITE_MUTATION_KEY,
    scope: LIST_WRITES,
    mutationFn: (id: string) => platform.api.deleteListIdea(id),
    onMutate: (id): PendingWrite => ({ show: (known) => known.filter((idea) => idea.id !== id) }),
    onSuccess: (_answer, id) => {
      queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) =>
        board ? { ...board, ideas: board.ideas.filter((idea) => idea.id !== id) } : board,
      );
      rereadBoard(queryClient);
    },
    onError: (error) => writeFailed(platform, queryClient, error, "Failed to delete the idea"),
  });

  const preview = useMutation({
    mutationFn: (url: string) => platform.api.previewListLink(url),
  });

  return { ideas, share, create, update, stepEpisode, remove, preview };
}

/** Where planned dates go: the account's time zone and default calendar. */
export type ListPlanSettings = { timezone: string; defaultCalendarId: string | null | undefined };

/** A date idea given a day, a new one, or none when `draft` is null; `plan` names the planning, so an edit made while it saves keeps it. */
export type ListPlanChange = { id: string; content: ListItemContent; draft: ListPlanDraft | null; plan: string };

type ListEventsApi = Pick<ListsApi, "createEvent" | "updateEvent" | "deleteEvent" | "listDateEventId">;

function ignoreNotFound(error: unknown): void {
  if (!isApiError(error) || error.statusCode !== 404) throw error;
}

/** Whether planning this date reaches the other member's calendar too. */
export function useListDateShared(platform: ListsPlatform, enabled: boolean, idea: Pick<ListIdea, "shareId"> | undefined): boolean {
  const queryClient = useQueryClient();
  const share = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.share }).data;
  return idea ? listDateShared(idea, share) : false;
}

/** Makes, moves and removes this account's own event for each planned date on the board, and says what its calendar then holds; a step that fails stays as it was, to be tried again. */
export async function syncListDateEvents(
  api: ListEventsApi,
  ideas: readonly ListIdea[],
  held: ListDateEvents,
  settings: ListPlanSettings,
  calendars: () => Promise<Calendar[]>,
  cleared?: string,
): Promise<{ held: ListDateEvents; failed: string[] }> {
  const { add, move, remove } = listDateEventChanges(ideas, held, cleared);
  const next: ListDateEvents = { ...held };
  const failed: string[] = [];
  const step = (plan: string, run: () => Promise<void>) =>
    run().catch(() => {
      failed.push(plan);
    });
  const timezone = settings.timezone;
  await Promise.all([
    ...add.map(({ plan, content, range }) =>
      step(plan, async () => {
        const calendarId = listPlanCalendarId(await calendars(), settings.defaultCalendarId);
        if (!calendarId) throw new Error("No calendar to plan in");
        const id = await api.listDateEventId(plan);
        await api.createEvent(listPlanEvent(content, range, calendarId, timezone), id).catch(async (error: unknown) => {
          // Another of this account's devices, or the event editor, made it already.
          if (!isApiError(error) || error.statusCode !== 409) throw error;
          await api.updateEvent(id, { ...range, timezone });
        });
        next[plan] = range;
      }),
    ),
    ...move.map(({ plan, range }) =>
      step(plan, async () => {
        // One deleted in Calendar stays deleted.
        await api.updateEvent(await api.listDateEventId(plan), { ...range, timezone }).catch(ignoreNotFound);
        next[plan] = range;
      }),
    ),
    ...remove.map((plan) =>
      step(plan, async () => {
        await api.deleteEvent(await api.listDateEventId(plan)).catch(ignoreNotFound);
        delete next[plan];
      }),
    ),
  ]);
  return { held: next, failed };
}

/** Brings the calendar in line with the cached board from the account's settings as they are now, keeping what it then holds there. */
async function syncDates(platform: ListsPlatform, queryClient: QueryClient, settings: ListPlanSettings, cleared?: string) {
  const ideas = cachedBoard(queryClient)?.ideas ?? [];
  const held = (await platform.api.getUserSettings()).listDateEvents ?? {};
  const calendars = () =>
    queryClient.fetchQuery({ queryKey: CALENDARS_QUERY_KEY, queryFn: () => platform.api.getCalendars(), staleTime: 60_000 });
  const result = await syncListDateEvents(platform.api, ideas, held, settings, calendars, cleared);
  const changed = JSON.stringify(result.held) !== JSON.stringify(held);
  if (changed) {
    await platform.api.updateUserSettings({ listDateEvents: result.held });
    platform.refreshSettings();
    await Promise.all([queryClient.invalidateQueries({ queryKey: EVENTS_QUERY_KEY }), invalidateEventTrash(queryClient)]);
  }
  return result;
}

/** Keeps this account's calendar holding its own event for each planned date on the board, the other member's of a shared list included; `held` is the account's `listDateEvents` once its settings loaded. Mount it once, where the board loads. */
export function useListDateEvents(
  platform: ListsPlatform,
  settings: ListPlanSettings & { held: ListDateEvents | undefined },
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  const ideas = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.ideas }).data;
  const { timezone, defaultCalendarId, held } = settings;
  const { mutate } = useMutation({
    scope: LIST_WRITES,
    mutationFn: () => syncDates(platform, queryClient, { timezone, defaultCalendarId }),
  });
  const { add, move, remove } = ideas && held ? listDateEventChanges(ideas, held) : { add: [], move: [], remove: [] };
  const pending = add.length + move.length + remove.length > 0;
  useEffect(() => {
    if (pending) mutate();
  }, [ideas, pending, mutate]);
}

/** Gives a date idea its day, moves it or clears it; this account's event follows at once, and the other member's when their Solace next loads the board. */
export function useListPlan(platform: ListsPlatform, settings: ListPlanSettings) {
  const queryClient = useQueryClient();
  const calendars = () =>
    queryClient.fetchQuery({ queryKey: CALENDARS_QUERY_KEY, queryFn: () => platform.api.getCalendars(), staleTime: 60_000 });
  return useMutation({
    mutationKey: LIST_WRITE_MUTATION_KEY,
    scope: LIST_WRITES,
    mutationFn: async ({ id, content, draft, plan }: ListPlanChange) => {
      const range = draft ? listPlanRange(draft, settings.timezone) : null;
      if (range && !listPlanCalendarId(await calendars(), settings.defaultCalendarId))
        throw new Error("Add a calendar first, then plan the date.");
      const board = cachedBoard(queryClient);
      const cached = board?.ideas.find((idea) => idea.id === id);
      const wording = listPlanWording(cached ? listDateShared(cached, board?.share) : false);
      // Other edits may have landed meanwhile, so the day goes onto the idea as it is now.
      const latest = cached?.content ?? content;
      const idea = await platform.api.updateListIdea(
        id,
        withListPlanned(latest, range ? { ...range, id: plan } : null),
        editShare(cachedBoard(queryClient), id),
        ideaVersion(board, id),
      );
      storeIdea(queryClient, idea);
      const { failed } = await syncDates(platform, queryClient, settings, range ? undefined : plan);
      if (failed.includes(plan)) throw new Error("The date is saved, but your calendar could not follow it yet.");
      if (!range) return wording.removed;
      return content.planned?.id ? wording.moved : wording.added;
    },
    onMutate: ({ id, draft, plan }) => {
      const planned = draft ? { ...listPlanRange(draft, settings.timezone), id: plan } : null;
      return showContent(id, (content) => withListPlanned(content, planned));
    },
    onSuccess: (message) => platform.notify(message, "success"),
    onError: (error) => writeFailed(platform, queryClient, error, "The date could not be planned."),
  });
}

/** A date given the day of the event the event editor saved for it, or none once that event is deleted. */
export type ListPlannedChange = { id: string; planned: ListPlanned | null };

/** Keeps on a date the day of its event as the event editor saved it, for apps that plan dates in that editor. */
export function useListPlanned(platform: ListsPlatform) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: LIST_WRITE_MUTATION_KEY,
    scope: LIST_WRITES,
    // Read when its turn comes, so edits queued before it are kept.
    mutationFn: async ({ id, planned }: ListPlannedChange) => {
      const board = cachedBoard(queryClient);
      const content = board?.ideas.find((idea) => idea.id === id)?.content;
      return content ? platform.api.updateListIdea(id, withListPlanned(content, planned), editShare(board, id), ideaVersion(board, id)) : null;
    },
    onMutate: ({ id, planned }) => showContent(id, (content) => withListPlanned(content, planned)),
    onSuccess: (idea) => {
      if (idea) storeIdea(queryClient, idea);
    },
    onError: (error) => writeFailed(platform, queryClient, error, "The date could not keep its day."),
  });
}

/** Under the API's 30 link reads a minute, leaving room for the ideas the user adds meanwhile. */
const PICTURE_REFRESH_PACE_MS = 2_500;

/** Once per `LIST_PICTURES_VERSION`, reads each linked idea's link again so ideas saved before sharper pictures get them; mount it once, where the board shows. */
export function useListPicturesRefresh(platform: ListsPlatform, enabled: boolean) {
  const queryClient = useQueryClient();
  const api = platform.api;
  const loaded = useQuery({ ...boardQuery(platform, queryClient, enabled), select: () => true }).data === true;
  const { mutateAsync: swapPicture } = useMutation({
    scope: LIST_WRITES,
    // Read when its turn comes, so edits queued before it are kept.
    mutationFn: async ({ id, image, url }: { id: string; image: string; url: string }) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const board = attempt === 0 ? cachedBoard(queryClient) : await api.listListIdeas();
        const content = board?.ideas.find((idea) => idea.id === id)?.content;
        if (!content || content.source?.url !== url || content.image === image) return null;
        try {
          return await api.updateListIdea(id, { ...content, image }, editShare(board, id), ideaVersion(board, id));
        } catch (error) {
          if (!isApiError(error) || error.statusCode !== 409 || attempt === 2) throw error;
        }
      }
      return null;
    },
    onSuccess: (idea) => {
      if (idea) storeIdea(queryClient, idea);
    },
  });

  useEffect(() => {
    if (!loaded) return;
    let stopped = false;
    const refresh = async () => {
      if (((await api.getUserSettings()).listPicturesVersion ?? 0) >= LIST_PICTURES_VERSION) return;
      const linked = (cachedBoard(queryClient)?.ideas ?? []).flatMap((idea) =>
        idea.content?.source ? [{ id: idea.id, url: idea.content.source.url }] : [],
      );
      let complete = true;
      for (const [index, { id, url }] of linked.entries()) {
        if (index > 0) await new Promise((resolve) => setTimeout(resolve, PICTURE_REFRESH_PACE_MS));
        if (stopped) return;
        const image = await api.previewListLink(url).then(
          (preview) => preview.image,
          (error: unknown) => {
            // A page the API could not read stays as it is; a dropped or limited read is tried again next time.
            if (!isApiError(error) || error.statusCode >= 500 || [408, 429].includes(error.statusCode))
              complete = false;
            return null;
          },
        );
        if (image && !stopped)
          await swapPicture({ id, image, url }).catch(() => {
            complete = false;
          });
      }
      if (!stopped && complete)
        await api.updateUserSettings({ listPicturesVersion: LIST_PICTURES_VERSION }, () => !stopped);
    };
    refresh().catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [api, loaded, queryClient, swapPicture]);
}

/** The account's own sections, kept in its sealed settings by the app. */
export type OwnListSections = { saved: ListSection[] | undefined; save: (sections: ListSection[]) => void };

export type ListSectionsChange = (sections: ListSection[]) => ListSection[];

/** The board's sections: the shared list's while this device holds its key, else the account's own. */
export function useListSections(platform: ListsPlatform, enabled: boolean, own: OwnListSections) {
  const queryClient = useQueryClient();
  const share = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.share });
  const shared = share.data?.key ? share.data : null;
  const sections = resolveListSections(shared ? shared.sections : own.saved);
  const showShare = (id: string, change: Partial<ListShareView>) =>
    queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) =>
      board?.share?.id === id ? { ...board, share: { ...board.share, ...change } } : board,
    );

  const save = useMutation({
    scope: { id: "list-sections" },
    mutationFn: async (change: ListSectionsChange) => {
      const cached = cachedBoard(queryClient);
      const current = cached?.share;
      if (!cached || !current || !listWriteShare(current)) {
        own.save(change(resolveListSections(own.saved)));
        return;
      }
      const saved = await platform.api.saveListSections(current, change, cached.ideas);
      showShare(saved.id, saved);
    },
    onMutate: async (change) => {
      const current = cachedBoard(queryClient)?.share ?? null;
      if (!current || !listWriteShare(current)) return {};
      await queryClient.cancelQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
      const sections = change(resolveListSections(current.sections));
      showShare(current.id, { sections });
      return { current };
    },
    onError: (error, _change, context) => {
      if (context?.current) showShare(context.current.id, { sections: context.current.sections });
      writeFailed(platform, queryClient, error, "The sections could not be saved.");
    },
  });

  return { sections, save: (change: ListSectionsChange) => save.mutate(change) };
}

/** Sharing the board with one other account: an invite link, joining from one, and stopping. */
export function useListSharing(platform: ListsPlatform, origin: () => string) {
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
  const failed = (fallback: string) => (error: unknown) => platform.notify(getErrorMessage(error, fallback), "error");

  const invite = useMutation({
    mutationFn: async () => {
      const share = cachedBoard(queryClient)?.share ?? null;
      if (share && !listWriteShare(share)) throw new Error("This shared list has ended.");
      const target = listWriteShare(share) ?? (await platform.api.createListShare());
      return platform.api.createListShareInvite(target, origin());
    },
    onSettled: reload,
    onError: failed("The invite could not be made."),
  });

  const join = useMutation({
    mutationFn: async (found: ListShareInviteView) => {
      const share = cachedBoard(queryClient)?.share ?? null;
      if (share?.id === found.shareId) throw new Error("This is your own invite link. Send it to the person you share with.");
      if (listSharePartner(share)) throw new Error("Stop sharing with your partner before joining another list.");
      if (share) {
        await platform.api.endListShare();
        await queryClient.fetchQuery({ ...boardQuery(platform, queryClient, true), staleTime: 0 });
      }
      await platform.api.joinListShare(found);
    },
    onSuccess: () => platform.notify("You now share your lists", "success"),
    onSettled: reload,
    onError: failed("The shared list could not be joined."),
  });

  const end = useMutation({
    mutationFn: () => platform.api.endListShare(),
    onSuccess: () => platform.notify("Sharing stopped. You both keep every idea.", "success"),
    onSettled: reload,
    onError: failed("Sharing could not be stopped."),
  });

  return { invite, join, end };
}

/** Reads a pasted invite once it parses; the cache key holds only the invite's id, never its secret. */
export function useListShareInvite(api: Pick<ListsApi, "openListShareInvite">, text: string | null) {
  const inviteId = text === null ? null : (parseListInvite(text)?.inviteId ?? null);
  return useQuery({
    queryKey: listShareInviteQueryKey(inviteId ?? ""),
    queryFn: () => api.openListShareInvite(text ?? ""),
    enabled: inviteId !== null,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

type ListWrites = Pick<ReturnType<typeof useListIdeas>, "create" | "remove">;

/** Adds an idea from a search result, a pasted link or typed text, with an Undo toast; `adding` names what is being read. */
export function useAddListIdea(platform: ListsPlatform, lists: ListWrites, sections: readonly ListSection[]) {
  const [adding, setAdding] = useState<string | null>(null);

  const added = (content: ListItemContent | null) => {
    if (!content) return;
    const id = newClientEntityId();
    lists.create.mutate({ id, content });
    platform.notify(`${content.title} added to ${listSectionOf(sections, content.kind).label}`, "success", () =>
      lists.remove.mutate(id),
    );
  };

  const read = (
    url: string,
    label: string,
    fromPreview: (preview: ListLinkPreview) => ListItemContent,
    failed: (error: unknown) => ListItemContent | null,
  ) => {
    setAdding(label);
    platform.api
      .previewListLink(url)
      .then(fromPreview, failed)
      .then(added)
      .catch(() => undefined)
      .finally(() => setAdding((current) => (current === label ? null : current)));
  };

  const addResult = (result: ListSearchResult) =>
    read(
      result.url,
      result.title,
      (preview) => listContentFromPreview(preview, result.kind),
      () => listContentFromSearchResult(result),
    );

  const addLink = (url: string, kind: string) =>
    read(
      url,
      url,
      (preview) => listContentFromPreview(preview, kind),
      (error) => {
        platform.notify(getErrorMessage(error, "That link could not be read."), "error");
        return null;
      },
    );

  const addTitle = (title: string, kind: string) => added(listContentFromTitle(title.slice(0, 300), kind));

  return { adding, addResult, addLink, addTitle };
}

/** One waking of the cat: what it is held to, the ideas it is dealt, its pick, and moving that one on with an Undo toast. */
export function useListCat(
  platform: ListsPlatform,
  lists: Pick<ReturnType<typeof useListIdeas>, "ideas" | "update">,
  section: string | null,
  sections: readonly ListSection[],
) {
  const ideas = lists.ideas.data ?? [];
  const deal = (wanted: ListCatWish, last?: string) => {
    const pool = listCatPool(ideas, wanted, sections);
    // Nothing left in a section or stage falls back to every idea.
    return pool.length > 0
      ? { wish: wanted, deck: dealListCat(pool, last) }
      : { wish: LIST_CAT_ANY, deck: dealListCat(listCatPool(ideas, LIST_CAT_ANY, sections), last) };
  };
  const [{ wish, deck, round }, setDealt] = useState(() => ({ ...deal({ kind: section, stage: null }), round: 0 }));
  const pickId = deck.at(-1)?.id;
  // Read from the board, since the other account may move or delete the idea while the cat makes up its mind.
  const content = ideas.find((idea) => idea.id === pickId)?.content ?? null;
  const move = content && LIST_CAT_MOVES[content.stage];

  const ask = (wanted: ListCatWish) => setDealt({ ...deal(wanted, pickId), round: round + 1 });
  const take = (open: (id: string) => void) => {
    if (!pickId || !content || !move) return;
    if (!move.to) return open(pickId);
    lists.update.mutate({ id: pickId, content: withListStage(content, move.to) });
    platform.notify(`${content.title} is in ${LIST_STAGE_LABELS[move.to]}.`, "success", () => lists.update.mutate({ id: pickId, content }));
  };
  return { wish, choices: (wanted: ListCatWish) => listCatChoices(ideas, wanted, sections), deck, round, title: content?.title ?? null, move, ask, take };
}

export type ListCat = ReturnType<typeof useListCat>;
