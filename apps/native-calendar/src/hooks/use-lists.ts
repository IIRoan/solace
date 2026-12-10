import { useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_LISTS_PREFERENCES,
  getErrorMessage,
  groupListIdeas,
  type ListWhereToWatchRequest,
  type ListsPreferences,
} from "@workspace/calendar-core";
import {
  useAddListIdea,
  useListIdeas,
  useListPicturesRefresh,
  useListSearch,
  useListSections,
  useListShareInvite,
  useListSharing,
  useListWhereToWatch,
  useListsAccess,
  type ListsPlatform,
} from "@workspace/calendar-client/use-lists";
import { useNativeUserSettings } from "@workspace/native-core/hooks/use-native-user-settings";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { APP_BASE_URL } from "@workspace/native-core/lib/constants";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useE2ee } from "@workspace/native-core/providers/E2eeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { sealedListStore } from "../lib/lists-sealed-store";

function useListsPlatform(): ListsPlatform {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return {
    api: calendarApiService,
    notify: (message, kind, undo) => toast(message, kind, undo ? { action: { label: "Undo", onPress: undo } } : undefined),
    refreshSettings: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.settings() }),
    sealedStore: user ? sealedListStore(user.id) : undefined,
  };
}

/** True for a signed-in account the API has granted Lists; asked without waiting for the keys to unlock. */
export function useNativeListsEnabled(): boolean {
  const { isAuthenticated } = useAuth();
  return useListsAccess(calendarApiService, isAuthenticated).data === true;
}

export function useNativeListIdeas() {
  const { isReady } = useE2ee();
  return useListIdeas(useListsPlatform(), useNativeListsEnabled() && isReady);
}

/** Gives ideas saved before sharper pictures theirs, once per account; only the Lists page mounts it. */
export function useNativeListPicturesRefresh() {
  const { isReady } = useE2ee();
  useListPicturesRefresh(useListsPlatform(), useNativeListsEnabled() && isReady);
}

/** Films, series, anime and games matching what is typed in the Lists search field. */
export function useNativeListSearch(text: string, kind: string | null) {
  return useListSearch(calendarApiService, text, kind);
}

/** Adds a search result, link or typed idea, offering Undo in a toast. */
export function useNativeAddListIdea(lists: Parameters<typeof useAddListIdea>[1]) {
  return useAddListIdea(useListsPlatform(), lists, useNativeListSections().sections);
}

/** The board's sections and their colours: the shared list's while one is open, else the account's own. */
export function useNativeListSections() {
  const { isReady } = useE2ee();
  const { settings, saveSetting } = useNativeUserSettings();
  const { toast } = useToast();
  return useListSections(useListsPlatform(), useNativeListsEnabled() && isReady, {
    saved: settings?.listSections,
    save: (sections) => {
      saveSetting({ listSections: sections }).catch((error: unknown) =>
        toast(getErrorMessage(error, "The sections could not be saved."), "error"),
      );
    },
  });
}

/** Which of the three services carry a watch idea in the country from Lists settings. */
export function useNativeListWhereToWatch(ideaId: string, request: ListWhereToWatchRequest | null) {
  return useListWhereToWatch(calendarApiService, ideaId, request);
}

/** Invite links point at the web app's Lists page, where the other account can open them or copy them into the app. */
export function useNativeListSharing() {
  return useListSharing(useListsPlatform(), () => {
    if (!APP_BASE_URL) throw new Error("This build does not know Solace's web address, so it cannot make invite links.");
    return APP_BASE_URL;
  });
}

/** The invite a pasted link names, once its secret opened the list key. */
export function useNativeListShareInvite(text: string | null) {
  return useListShareInvite(calendarApiService, text);
}

/** Lists settings, sealed with the account's other preferences; a failed save is reported in a toast. */
export function useNativeListsPreferences() {
  const { settings, saveSetting } = useNativeUserSettings();
  const { toast } = useToast();
  const preferences = settings?.lists ?? DEFAULT_LISTS_PREFERENCES;
  const save = (change: Partial<ListsPreferences>) => {
    saveSetting({ lists: { ...preferences, ...change } }).catch((error: unknown) =>
      toast(getErrorMessage(error, "Lists settings could not be saved."), "error"),
    );
  };
  return { preferences, save };
}

/** Whether Done is hidden from the Lists page, how many ideas it holds, and a toggle saved with the account. */
export function useNativeHideDone() {
  const { preferences, save } = useNativeListsPreferences();
  const { ideas } = useNativeListIdeas();
  const { sections } = useNativeListSections();
  const hidden = preferences.hideDone === true;
  return {
    hidden,
    count: groupListIdeas(ideas.data ?? [], null, sections).done.length,
    toggle: () => save({ hideDone: !hidden }),
  };
}
