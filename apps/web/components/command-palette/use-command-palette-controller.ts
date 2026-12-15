"use client";

import { useState, useEffect, useReducer } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSettings } from "@/hooks/use-settings";
import { useEventTrash } from "@/hooks/use-event-trash";
import { useListsHref } from "@/hooks/use-lists";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import type { UserSettings } from "@/lib/types/calendar";
import { useCommandPaletteList } from "@/hooks/use-command-palette-list";
import type { PaletteView } from "./constants";
import { getDialogTitle } from "./command-palette-nav";
import {
  createInitialChromeState,
  initialBusyState,
  paletteBusyReducer,
  paletteChromeReducer,
} from "./command-palette-ui-state";
import {
  persistAccountDeletion,
  persistPasswordChange,
  persistProfileUpdate,
  persistSettingsReset,
  persistSettingsUpdate,
} from "./command-palette-actions";
import {
  buildUnifiedSettingsSearchItems,
  buildUnifiedSettingsSections,
} from "../settings/unified-settings-nav";
import { useSession } from "@/lib/auth-client";
import { summarizeLinkedAuthAccounts } from "@workspace/calendar-core";
import { useLinkedAuthAccounts } from "@/hooks/use-linked-auth-accounts";
import { useNumberedShortcuts, useIsMobile } from "@workspace/ui/hooks";

type UseCommandPaletteControllerOptions = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialView: string;
  /** The list stays beside the pages, so a click shows a page and a double click enters it. */
  beside: boolean;
};

export function useCommandPaletteController({
  open,
  onOpenChange,
  initialView,
  beside,
}: UseCommandPaletteControllerOptions) {
  const calendarData = useSharedCalendarData();
  const { calendars } = calendarData;
  const { trash } = useEventTrash();
  const listsHref = useListsHref();
  const { settings, loading, updateSettings, resetSettings } = useSettings();
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionLoading } = useSession();
  const sessionUserId = session?.user?.id ?? null;
  const sessionEmail = session?.user?.email ?? null;
  const accountsQuery = useLinkedAuthAccounts();

  const isMobile = useIsMobile();

  const [chrome, dispatchChrome] = useReducer(
    paletteChromeReducer,
    undefined,
    () => createInitialChromeState(initialView as PaletteView),
  );
  const currentView = chrome.navHistory[chrome.navHistory.length - 1] ?? "main";
  const [busy, dispatchBusy] = useReducer(paletteBusyReducer, initialBusyState);
  const [localSettings, setLocalSettings] = useState<UserSettings | null>(null);

  const activeSubscriptionEditCalendarId = currentView.startsWith(
    "subscriptions",
  )
    ? chrome.subscriptionEditCalendarId
    : undefined;

  const goForward = (
    next: PaletteView,
    options?: { preservePasskeyAddMode?: boolean },
  ) => {
    dispatchChrome({
      type: "goForward",
      view: next,
      preservePasskeyAddMode: options?.preservePasskeyAddMode,
    });
  };

  const goBack = () => {
    dispatchChrome({ type: "goBack" });
  };

  const showMainView = () => {
    dispatchChrome({ type: "showMain" });
  };

  const linkedAccounts = accountsQuery.data ?? [];
  const { hasPasswordAccount } = summarizeLinkedAuthAccounts(linkedAccounts);
  const accountImage =
    busy.localImageOverride !== undefined
      ? busy.localImageOverride
      : (session?.user?.image ?? null);

  useEffect(() => {
    if (!settings) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setLocalSettings(settings);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [settings]);

  useEffect(() => {
    if (!open) {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        dispatchChrome({
          type: "resetHistory",
          view: initialView as PaletteView,
        });
      });
      return () => {
        cancelled = true;
      };
    }
  }, [open, initialView]);

  useEffect(() => {
    if (open) {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) {
          dispatchChrome({
            type: "resetHistory",
            view: initialView as PaletteView,
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [initialView, open]);

  const sections = buildUnifiedSettingsSections({
    calendarCount: calendars.length,
    trashCount: trash.data?.length ?? 0,
    hasLists: Boolean(listsHref),
  });
  const rootItems = sections.flatMap((section) => section.items);
  const searchItems = buildUnifiedSettingsSearchItems(sections);

  useNumberedShortcuts(
    rootItems.map((item) => () => goForward(item.targetView as PaletteView)),
    open && currentView === "main",
  );

  const updateSetting = async <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => {
    if (!localSettings || busy.saving) return;

    const previous = localSettings;
    const newSettings = { ...localSettings, [key]: value };
    setLocalSettings(newSettings);

    dispatchBusy({ type: "setSaving", value: true });
    const result = await persistSettingsUpdate({
      updateSettings,
      next: newSettings,
    });
    if (!result.ok) {
      setLocalSettings(previous);
    }
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleReset = async () => {
    dispatchBusy({ type: "setSaving", value: true });
    const result = await persistSettingsReset({ resetSettings });
    if (result.ok) {
      onOpenChange(false);
    }
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleDeleteAccount = async () => {
    dispatchBusy({ type: "setDeletingAccount", value: true });
    const result = await persistAccountDeletion({ queryClient });
    if (result.ok) {
      onOpenChange(false);
      window.location.href = "/";
    }
    dispatchBusy({ type: "setDeletingAccount", value: false });
  };

  const handleChangePassword = async ({
    currentPassword,
    newPassword,
  }: {
    currentPassword: string;
    newPassword: string;
  }) => {
    if (!sessionUserId || !sessionEmail) {
      throw new Error("Your session is unavailable. Reload the page and try again.");
    }

    dispatchBusy({ type: "setChangingPassword", value: true });
    const result = await persistPasswordChange({
      sessionUserId,
      email: sessionEmail,
      currentPassword,
      newPassword,
    });
    dispatchBusy({ type: "setChangingPassword", value: false });
    if (result.ok === false) {
      throw result.error;
    }
  };

  const handleUpdateProfile = async (input: { image: string | null }) => {
    dispatchBusy({ type: "setUpdatingProfile", value: true });
    const result = await persistProfileUpdate({ ...input, queryClient });
    if (result.ok) {
      dispatchBusy({ type: "setLocalImageOverride", value: result.image });
    }
    dispatchBusy({ type: "setUpdatingProfile", value: false });
    if (result.ok === false) {
      throw result.error;
    }
  };

  const paletteList = useCommandPaletteList({
    items: rootItems,
    searchItems,
    open,
    atList: currentView === "main",
    openItem: (item) => goForward(item.targetView as PaletteView),
    showList: showMainView,
    beside,
  });

  return {
    calendars,
    sections,
    loading,
    localSettings,
    isMobile,
    currentView,
    busy,
    chrome,
    session,
    sessionLoading,
    accountImage,
    hasPasswordAccount,
    activeSubscriptionEditCalendarId,
    goForward,
    goBack,
    updateSetting,
    handleReset,
    handleDeleteAccount,
    handleChangePassword,
    handleUpdateProfile,
    paletteList,
    title: getDialogTitle(currentView),
    setSubscriptionEditCalendarId: (calendarId: string | undefined) =>
      dispatchChrome({
        type: "setSubscriptionEditCalendarId",
        calendarId,
      }),
  };
}
