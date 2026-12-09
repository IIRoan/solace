"use client";

import {
  DEFAULT_LISTS_PREFERENCES,
  type ListIdea,
  type ListItemContent,
  type ListWhereToWatchRequest,
  type ListsPreferences,
} from "@workspace/calendar-core";
import {
  useAddListIdea as useSharedAddListIdea,
  useListIdeas as useSharedListIdeas,
  useListPicturesRefresh as useSharedListPicturesRefresh,
  useListSearch as useSharedListSearch,
  useListSections as useSharedListSections,
  useListShareInvite as useSharedListShareInvite,
  useListSharing as useSharedListSharing,
  useListWhereToWatch as useSharedListWhereToWatch,
  useListsAccess as useSharedListsAccess,
  type ListsPlatform,
} from "@workspace/calendar-client/use-lists";
import { toast } from "@workspace/ui/lib/toast";

import { useSettings } from "@/hooks/use-settings";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";
import { useSession } from "@/lib/auth-client";
import { calendarApiService } from "@/lib/calendar-api-service";

export const LISTS_PATH = "/lists";

/** What the board can show: still opening, not granted to this account, failed, or the ideas. */
export type ListsState = "loading" | "unavailable" | "error" | "ready";

function notify(message: string, kind: "success" | "error", undo?: () => void) {
  if (kind === "error") toast.error(message);
  else toast.success(message, undo ? { action: { label: "Undo", onClick: undo } } : undefined);
}

function useListsPlatform(): ListsPlatform {
  const { refetchSettings } = useSettings();
  return { api: calendarApiService, notify, refreshSettings: () => void refetchSettings().catch(() => undefined) };
}

/** Access needs only the session, so it is asked while the keys are still unlocking. */
function useAccessQuery() {
  const signedIn = Boolean(useSession().data?.user);
  const unlocked = useUnlockedUserId() !== null;
  return { unlocked, access: useSharedListsAccess(calendarApiService, signedIn) };
}

/** The Lists link, shown only once the account is known to have Lists. */
export function useListsHref(): string | undefined {
  return useAccessQuery().access.data === true ? LISTS_PATH : undefined;
}

/** True while the first access answer is on its way; a failed try stops the wait so a page never hangs on it. */
export function useListsAccessChecking(): boolean {
  const { access } = useAccessQuery();
  return access.isLoading && access.failureCount === 0;
}

type QueryStatus = { isPending: boolean; isError: boolean };

export function listsBoardState(unlocked: boolean, access: QueryStatus & { data?: boolean }, ideas: QueryStatus): ListsState {
  if (!unlocked || access.isPending) return "loading";
  if (access.isError) return "error";
  if (access.data !== true) return "unavailable";
  if (ideas.isPending) return "loading";
  return ideas.isError ? "error" : "ready";
}

/** The board's ideas and their writes, loaded only for accounts with Lists. */
export function useListIdeas() {
  const { unlocked, access } = useAccessQuery();
  const enabled = unlocked && access.data === true;
  const shared = useSharedListIdeas(useListsPlatform(), enabled);
  const state = listsBoardState(unlocked, access, shared.ideas);
  const retry = () => {
    void (access.isError ? access.refetch() : shared.ideas.refetch()).catch(() => undefined);
  };
  return { enabled, state, retry, ...shared };
}

/** Gives ideas saved before sharper pictures theirs, once per account; only the Lists page mounts it. */
export function useListPicturesRefresh() {
  const { unlocked, access } = useAccessQuery();
  useSharedListPicturesRefresh(useListsPlatform(), unlocked && access.data === true);
}

type IdeaWrites = {
  remove: { mutate: (id: string) => unknown };
  create: { mutate: (change: { id: string; content: ListItemContent }) => unknown };
};

/** Deletes an idea, offering Undo in a toast that puts the same sealed content back under its id. */
export function deleteListIdea(lists: IdeaWrites, idea: ListIdea) {
  lists.remove.mutate(idea.id);
  const content = idea.content;
  if (!content) return;
  toast.success("Idea deleted", {
    action: { label: "Undo", onClick: () => lists.create.mutate({ id: idea.id, content }) },
  });
}

/** Films, series, anime and games matching what is typed in the Lists search field. */
export function useListSearch(text: string, kind: string | null) {
  return useSharedListSearch(calendarApiService, text, kind);
}

/** Adds a search result, link or typed idea, offering Undo in a toast. */
export function useAddListIdea(lists: Parameters<typeof useSharedAddListIdea>[1]) {
  return useSharedAddListIdea(useListsPlatform(), lists, useListSections().sections);
}

/** The board's sections and their colours: the shared list's while one is open, else the account's own. */
export function useListSections() {
  const { unlocked, access } = useAccessQuery();
  const { settings, updateSettings } = useSettings();
  return useSharedListSections(useListsPlatform(), unlocked && access.data === true, {
    saved: settings?.listSections,
    save: (sections) => {
      updateSettings({ listSections: sections }).catch(() => toast.error("The sections could not be saved."));
    },
  });
}

/** Which of the three services carry a watch idea in the country from Lists settings. */
export function useListWhereToWatch(ideaId: string, request: ListWhereToWatchRequest | null) {
  return useSharedListWhereToWatch(calendarApiService, ideaId, request);
}

/** Invite links point at this site's Lists page. */
export function useListSharing() {
  return useSharedListSharing(useListsPlatform(), () => window.location.origin);
}

/** The invite a pasted link names, once its secret opened the list key. */
export function useListShareInvite(text: string | null) {
  return useSharedListShareInvite(calendarApiService, text);
}

/** Lists settings, sealed with the account's other preferences. */
export function useListsPreferences() {
  const { settings, updateSettings } = useSettings();
  const preferences = settings?.lists ?? DEFAULT_LISTS_PREFERENCES;
  const save = (change: Partial<ListsPreferences>) => updateSettings({ lists: { ...preferences, ...change } });
  return { preferences, save };
}
