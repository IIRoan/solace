import { useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_LISTS_PREFERENCES,
  LIST_CAT_ANY,
  LIST_CAT_MIN_IDEAS,
  getErrorMessage,
  groupListIdeas,
  isEventNotFoundError,
  listCatPool,
  listEventSeed,
  listPlanDraft,
  listDateShared,
  listPlanRange,
  listPlanWording,
  listStageHidden,
  listStageVisibility,
  newClientEntityId,
  parseListItemContent,
  resolveTimeFormat,
  resolveTimezone,
  type CalendarEvent,
  type ListHideableStage,
  type ListItemContent,
  type ListWhereToWatchRequest,
  type ListsPreferences,
} from "@workspace/calendar-core";
import {
  useAddListIdea,
  useListCat,
  useListDateEvents,
  useListIdeas,
  useListPicturesRefresh,
  useListPlaceMap,
  useListPlaceSearch,
  useListPlanned,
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
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { sealedListStore } from "@/lib/lists-sealed-store";
import { useSheet } from "@/providers/SheetProvider";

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

/** Keeps this account's calendar holding its own event for each planned date, the other member's of a shared list included; only the Lists page mounts it. */
export function useNativeListDateEvents() {
  const { isReady } = useE2ee();
  const { settings } = useNativeUserSettings();
  useListDateEvents(
    useListsPlatform(),
    {
      timezone: resolveTimezone(settings?.timezone),
      defaultCalendarId: settings?.defaultCalendarId,
      held: settings ? (settings.listDateEvents ?? {}) : undefined,
    },
    useNativeListsEnabled() && isReady,
  );
}

/** How planning this date is worded, naming both calendars when it sits on a list someone has joined. */
export function useNativeListPlanWording(id: string) {
  const { ideas, share } = useNativeListIdeas();
  const idea = ideas.data?.find((candidate) => candidate.id === id);
  return listPlanWording(idea ? listDateShared(idea, share.data) : false);
}

/** The time zone and clock a date's day shows in. */
export function useNativeListPlan() {
  const { settings } = useNativeUserSettings();
  return { timezone: resolveTimezone(settings?.timezone), timeFormat: resolveTimeFormat(settings?.timeFormat) };
}

/** Opens this account's event for a date in the event editor, or a new one seeded from the date on its day, else this evening; what the editor saves or deletes goes back on the date, and so to the other member's calendar. */
export function useNativeListEventSheet() {
  const { openEventSheet } = useSheet();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { timezone } = useNativeListPlan();
  const { mutate: keep } = useListPlanned(useListsPlatform());
  // An event deleted in Calendar, or not yet made on this account for a date the other member planned, is not found, so the date starts it anew.
  const linkedEvent = (eventId: string) =>
    queryClient
      .fetchQuery({ queryKey: QUERY_KEYS.eventDetail(eventId), queryFn: () => calendarApiService.getEvent(eventId) })
      .then(
        () => true,
        (error: unknown) => {
          if (isEventNotFoundError(error)) return false;
          throw error;
        },
      );
  const open = async (id: string, content: ListItemContent) => {
    const planned = content.planned;
    const plan = planned?.id ?? newClientEntityId();
    const eventId = await calendarApiService.listDateEventId(plan);
    const onSaved = (event: CalendarEvent) => {
      // One occurrence of a repeating date gets a row of its own, and the date stays with its series.
      if (event.id !== eventId) return;
      keep({ id, planned: { start: new Date(event.start).toISOString(), end: new Date(event.end).toISOString(), id: plan } });
    };
    if (planned?.id && (await linkedEvent(eventId))) {
      openEventSheet({ type: "edit", eventId, onSaved, onDeleted: () => keep({ id, planned: null }) });
      return;
    }
    const range = planned ? { start: planned.start, end: planned.end } : listPlanRange(listPlanDraft(undefined, timezone), timezone);
    openEventSheet({ type: "create", eventId, sharedId: !!planned?.id, values: listEventSeed(content), ...range, onSaved });
  };
  return (id: string, content: ListItemContent) => {
    open(id, content).catch((error: unknown) => toast(getErrorMessage(error, "The date's event could not be opened."), "error"));
  };
}

/** Films, series, anime and games matching what is typed in the Lists search field. */
export function useNativeListSearch(text: string, kind: string | null) {
  return useListSearch(calendarApiService, text, kind);
}

/** Saves an idea, refusing content that would not parse back and so leave the idea unopenable. */
export function useNativeSaveListIdea(id: string, content: ListItemContent | null | undefined) {
  const { update } = useNativeListIdeas();
  const { toast } = useToast();
  return (next: ListItemContent) => {
    if (next === content) return;
    if (parseListItemContent(next)) update.mutate({ id, content: next });
    else toast("That change could not be saved.", "error");
  };
}

/** Places Apple Maps suggests for what is typed in a place field. */
export function useNativeListPlaceSearch(text: string) {
  return useListPlaceSearch(calendarApiService, text);
}

/** Apple's map around the place shown above a place page's results, in the app's appearance. */
export function useNativeListPlaceMap(place: { latitude: number; longitude: number } | null) {
  const { colorScheme } = useTheme();
  return useListPlaceMap(calendarApiService, place, colorScheme);
}

/** Adds a search result, link or typed idea, offering Undo in a toast. */
export function useNativeAddListIdea(lists: Parameters<typeof useAddListIdea>[1]) {
  return useAddListIdea(useListsPlatform(), lists, useNativeListSections().sections);
}

/** The cat that picks an idea for the user, dealt from the section shown. */
export function useNativeListCat(lists: Parameters<typeof useListCat>[1], section: string | null, sections: Parameters<typeof useListCat>[3]) {
  return useListCat(useListsPlatform(), lists, section, sections);
}

/** Whether anything is left for the cat to choose between. */
export function useNativeListCatCanPick() {
  const { ideas } = useNativeListIdeas();
  const { sections } = useNativeListSections();
  return listCatPool(ideas.data ?? [], LIST_CAT_ANY, sections).length >= LIST_CAT_MIN_IDEAS;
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

/** Whether Done or On hold is hidden from the Lists page, how many ideas it holds, and a toggle saved with the account. */
export function useNativeStageVisibility() {
  const { preferences, save } = useNativeListsPreferences();
  const { ideas } = useNativeListIdeas();
  const { sections } = useNativeListSections();
  const groups = groupListIdeas(ideas.data ?? [], null, sections);
  const control = (stage: ListHideableStage) => {
    const hidden = listStageHidden(preferences, stage);
    return {
      hidden,
      count: groups[stage].length,
      toggle: () => save(listStageVisibility(stage, !hidden)),
    };
  };
  return { hold: control("hold"), done: control("done") };
}
