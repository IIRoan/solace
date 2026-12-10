import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  LISTS_ACCESS_QUERY_KEY,
  LIST_IDEAS_QUERY_KEY,
  LIST_PICTURES_VERSION,
  LIST_SEARCH_SITES,
  getErrorMessage,
  isApiError,
  listContentFromPreview,
  listContentFromSearchResult,
  listContentFromTitle,
  listSearchQuery,
  listSearchQueryKey,
  listWhereToWatchQueryKey,
  listShareInviteQueryKey,
  listSectionOf,
  listSharePartner,
  listWriteShare,
  mergeListSearchAnswers,
  parseListInvite,
  newClientEntityId,
  resolveListSections,
  type ListBoard,
  type ListIdea,
  type ListItemContent,
  type ListLinkPreview,
  type ListSearchResult,
  type ListSection,
  type ListShareInviteView,
  type ListWhereToWatchRequest,
} from "@workspace/calendar-core";
import type { CalendarApiService } from "./calendar-api-service";
import type { SealedListStore } from "./sealed-list-store";

export type { SealedListStore } from "./sealed-list-store";

export type ListsApi = Pick<
  CalendarApiService,
  | "getListsAccess"
  | "listListIdeas"
  | "createListIdea"
  | "updateListIdea"
  | "deleteListIdea"
  | "previewListLink"
  | "listWhereToWatch"
  | "searchListTitles"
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

export type ListIdeaChange = { id: string; content: ListItemContent };

type IdeasSnapshot = { previous?: ListBoard };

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

type ListSearchSite = (typeof LIST_SEARCH_SITES)[number];

/** One site's titles; its last answer stays shown until it answers the newer query. */
function useSiteSearch(api: Pick<ListsApi, "searchListTitles">, query: string | null, site: ListSearchSite) {
  const search = useQuery({
    queryKey: listSearchQueryKey(query ?? "", site.source),
    queryFn: () => (query ? api.searchListTitles(query, site.source) : Promise.resolve([])),
    enabled: query !== null,
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { site, search };
}

/** Titles matching what is typed, each site asked once typing pauses and shown as it answers, the section in view's `kind` first; `sites` says which have, `message` why there are none. */
export function useListSearch(api: Pick<ListsApi, "searchListTitles">, text: string, kind: string | null) {
  const typed = listSearchQuery(text);
  const [query, setQuery] = useState(typed);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  // One hook per site, not useQueries, so each keeps its placeholder when the query changes.
  const answers = [
    useSiteSearch(api, query, LIST_SEARCH_SITES[0]),
    useSiteSearch(api, query, LIST_SEARCH_SITES[1]),
    useSiteSearch(api, query, LIST_SEARCH_SITES[2]),
    useSiteSearch(api, query, LIST_SEARCH_SITES[3]),
  ];
  const answered = typed !== null && typed === query;
  const sites = answers.map(({ site, search }) => ({
    ...site,
    done: answered && !search.isPlaceholderData && !search.isFetching,
  }));
  const arrived = answers
    .filter(({ search }) => search.data !== undefined)
    .sort((a, b) => a.search.dataUpdatedAt - b.search.dataUpdatedAt)
    .map(({ site, search }) => ({ source: site.source, results: search.data ?? [] }));
  const results = typed === null ? [] : mergeListSearchAnswers(typed, arrived, kind);
  const searching = typed !== null && sites.some((site) => !site.done);
  let message: string | null = null;
  if (answered && !searching && results.length === 0) {
    message = answers.every(({ search }) => search.isError)
      ? "Search is not available right now."
      : "No shows, anime or games match.";
  }
  return { results, sites, searching, message };
}

async function changeCachedIdeas(
  queryClient: QueryClient,
  change: (ideas: ListIdea[]) => ListIdea[],
): Promise<IdeasSnapshot> {
  await queryClient.cancelQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
  const previous = queryClient.getQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY);
  if (previous) queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, { ...previous, ideas: change(previous.ideas) });
  return { previous };
}

/** Upserts, since a refresh that ran while the write was on its way may not have it yet. */
function storeIdea(queryClient: QueryClient, idea: ListIdea) {
  queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) => {
    if (!board) return board;
    const known = board.ideas.some((cached) => cached.id === idea.id);
    const ideas = known ? board.ideas.map((cached) => (cached.id === idea.id ? idea : cached)) : [...board.ideas, idea];
    return { ...board, ideas };
  });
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

/** The board's ideas with optimistic writes; a failed write rolls back and reloads the list. */
export function useListIdeas(platform: ListsPlatform, enabled: boolean) {
  const queryClient = useQueryClient();
  const ideas = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.ideas });
  const share = useQuery({ ...boardQuery(platform, queryClient, enabled), select: (board: ListBoard) => board.share });
  const failed = (error: unknown, fallback: string, context: IdeasSnapshot | undefined) => {
    if (context?.previous) queryClient.setQueryData(LIST_IDEAS_QUERY_KEY, context.previous);
    platform.notify(getErrorMessage(error, fallback), "error");
    return queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
  };

  const create = useMutation({
    scope: LIST_WRITES,
    mutationFn: ({ id, content }: ListIdeaChange) =>
      platform.api.createListIdea(id, content, listWriteShare(cachedBoard(queryClient)?.share ?? null)),
    onMutate: ({ id, content }) => {
      const shareId = listWriteShare(cachedBoard(queryClient)?.share ?? null)?.id ?? null;
      return changeCachedIdeas(queryClient, (cached) => [
        ...cached,
        { id, shareId, content, createdAt: new Date(), updatedAt: new Date() },
      ]);
    },
    onSuccess: (idea) => storeIdea(queryClient, idea),
    onError: (error, _change, context) => failed(error, "Failed to save the idea", context),
  });

  const update = useMutation({
    scope: LIST_WRITES,
    mutationFn: ({ id, content }: ListIdeaChange) =>
      platform.api.updateListIdea(id, content, editShare(cachedBoard(queryClient), id)),
    onMutate: ({ id, content }) =>
      changeCachedIdeas(queryClient, (cached) =>
        cached.map((idea) => (idea.id === id ? { ...idea, content } : idea)),
      ),
    onSuccess: (idea) => storeIdea(queryClient, idea),
    onError: (error, _change, context) => failed(error, "Failed to save the idea", context),
  });

  const remove = useMutation({
    scope: LIST_WRITES,
    mutationFn: (id: string) => platform.api.deleteListIdea(id),
    onMutate: (id: string) =>
      changeCachedIdeas(queryClient, (cached) => cached.filter((idea) => idea.id !== id)),
    onSuccess: (_answer, id) =>
      queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) =>
        board ? { ...board, ideas: board.ideas.filter((idea) => idea.id !== id) } : board,
      ),
    onError: (error, _id, context) => failed(error, "Failed to delete the idea", context),
  });

  const preview = useMutation({
    mutationFn: (url: string) => platform.api.previewListLink(url),
  });

  return { ideas, share, create, update, remove, preview };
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
    mutationFn: async ({ id, image }: { id: string; image: string }) => {
      const board = cachedBoard(queryClient);
      const content = board?.ideas.find((idea) => idea.id === id)?.content;
      return content && content.image !== image
        ? api.updateListIdea(id, { ...content, image }, editShare(board, id))
        : null;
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
          await swapPicture({ id, image }).catch(() => {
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

  const save = useMutation({
    scope: { id: "list-sections" },
    mutationFn: async (change: ListSectionsChange) => {
      const current = cachedBoard(queryClient)?.share ?? null;
      if (!current || !listWriteShare(current)) {
        own.save(change(resolveListSections(own.saved)));
        return;
      }
      const saved = await platform.api.saveListSections(current, change);
      queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, (board) =>
        board?.share?.id === saved.id ? { ...board, share: saved } : board,
      );
    },
    onMutate: async (change) => {
      const current = cachedBoard(queryClient)?.share ?? null;
      if (!current || !listWriteShare(current)) return {};
      await queryClient.cancelQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
      const previous = cachedBoard(queryClient);
      const sections = change(resolveListSections(current.sections));
      if (previous?.share) queryClient.setQueryData<ListBoard>(LIST_IDEAS_QUERY_KEY, { ...previous, share: { ...previous.share, sections } });
      return { previous };
    },
    onError: (error, _change, context) => {
      if (context?.previous) queryClient.setQueryData(LIST_IDEAS_QUERY_KEY, context.previous);
      platform.notify(getErrorMessage(error, "The sections could not be saved."), "error");
      return queryClient.invalidateQueries({ queryKey: LIST_IDEAS_QUERY_KEY, exact: true });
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
