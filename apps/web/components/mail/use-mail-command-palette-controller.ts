"use client";

import { useEffect, useReducer, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { summarizeLinkedAuthAccounts, type UserSettings } from "@workspace/calendar-core";
import { authClient, useSession } from "@/lib/auth-client";
import { useLinkedAuthAccounts } from "@/hooks/use-linked-auth-accounts";
import { useSettings } from "@/hooks/use-settings";
import { usePrivateSearchIndexControls } from "@/hooks/use-private-search-index-controls";
import { useListsHref } from "@/hooks/use-lists";
import { useMailVacationResponse, type MailConnection } from "@/hooks/use-mail-vacation-response";
import { useCommandPaletteList } from "@/hooks/use-command-palette-list";
import type { JmapMailbox, LabelDef } from "@/lib/mail/types";
import {
  initialBusyState,
  paletteBusyReducer,
} from "@/components/command-palette/command-palette-ui-state";
import {
  runMailAccountDeletion,
  runMailPasswordChange,
  runMailProfileUpdate,
  runMailSettingUpdate,
} from "./mail-command-palette-actions";
import { buildMailPaletteSearchItems, buildMailPaletteSections } from "./mail-command-palette-items";
import {
  createInitialMailChromeState,
  mailPaletteChromeReducer,
  type MailPaletteView,
} from "./mail-command-palette-ui-state";

export type UseMailCommandPaletteControllerOptions = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mailboxes: JmapMailbox[];
  onCreateMailbox?: (name: string) => Promise<void>;
  onDeleteMailbox?: (id: string) => Promise<void>;
  onRenameMailbox?: (id: string, name: string) => Promise<void>;
  onReorderMailboxes?: (reordered: JmapMailbox[]) => void;
  labels: LabelDef[];
  onCreateLabel?: (name: string, color: string) => Promise<LabelDef | null>;
  onUpdateLabel?: (
    labelId: string,
    updates: { name: string; color: string },
  ) => Promise<void>;
  onDeleteLabel?: (id: string) => Promise<void>;
  initialView?: string;
  mailConnection?: MailConnection | null;
  /** The list stays beside the pages, so a click shows a page and a double click enters it. */
  beside: boolean;
};

export function useMailCommandPaletteController({
  open,
  onOpenChange,
  mailboxes,
  onCreateMailbox,
  onDeleteMailbox,
  onRenameMailbox,
  onReorderMailboxes,
  labels,
  onCreateLabel,
  onUpdateLabel,
  onDeleteLabel,
  initialView,
  mailConnection = null,
  beside,
}: UseMailCommandPaletteControllerOptions) {
  const [chrome, dispatchChrome] = useReducer(
    mailPaletteChromeReducer,
    undefined,
    () => createInitialMailChromeState(),
  );
  const currentView = chrome.navHistory[chrome.navHistory.length - 1] ?? "main";
  const [busy, dispatchBusy] = useReducer(paletteBusyReducer, initialBusyState);
  const [localSettings, setLocalSettings] = useState<UserSettings | null>(null);
  const privateSearchIndex = usePrivateSearchIndexControls();

  const { data: session, isPending: sessionLoading } = useSession();
  const sessionUserId = session?.user?.id ?? null;
  const sessionEmail = session?.user?.email ?? null;
  const { settings, updateSettings } = useSettings();
  const queryClient = useQueryClient();
  const accountsQuery = useLinkedAuthAccounts();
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
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (!open) {
        dispatchChrome({ type: "reset", view: "main" });
        return;
      }
      if (initialView) {
        dispatchChrome({
          type: "reset",
          view: initialView as MailPaletteView,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, initialView]);

  const goForward = (
    next: MailPaletteView,
    options?: { passkeyAddMode?: boolean },
  ) => {
    dispatchChrome({
      type: "goForward",
      view: next,
      passkeyAddMode: options?.passkeyAddMode,
    });
  };

  const goBack = () => {
    dispatchChrome({ type: "goBack" });
  };

  const updateSetting = async <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => {
    await runMailSettingUpdate({
      localSettings,
      saving: busy.saving,
      key,
      value,
      setLocalSettings,
      setSaving: (saving) => dispatchBusy({ type: "setSaving", value: saving }),
      updateSettings,
    });
  };

  const handleDeleteAccount = (password: string) =>
    runMailAccountDeletion({
      queryClient,
      userId: sessionUserId,
      email: sessionEmail,
      password,
      setBusy: (value) =>
        dispatchBusy({ type: "setDeletingAccount", value }),
      onDeleted: () => {
        onOpenChange(false);
        window.location.href = "/";
      },
    });

  const handleChangePassword = (input: {
    currentPassword: string;
    newPassword: string;
  }) =>
    runMailPasswordChange({
      ...input,
      sessionUserId,
      sessionEmail,
      setBusy: (value) =>
        dispatchBusy({ type: "setChangingPassword", value }),
    });

  const handleUpdateProfile = (input: { image: string | null }) =>
    runMailProfileUpdate({
      image: input.image,
      queryClient,
      setBusy: (value) =>
        dispatchBusy({ type: "setUpdatingProfile", value }),
      onImageUpdated: (image) =>
        dispatchBusy({ type: "setLocalImageOverride", value: image }),
    });

  const listsHref = useListsHref();
  const vacation = useMailVacationResponse(mailConnection, sessionUserId);
  const autoReplyBadge = vacation.supported
    ? vacation.response?.isEnabled
      ? "On"
      : "Off"
    : undefined;
  const sections = buildMailPaletteSections({
    timezone: settings?.timezone,
    beside,
    hasLists: Boolean(listsHref),
    autoReplyBadge,
    mailboxCount: mailboxes.length,
  });
  const paletteList = useCommandPaletteList({
    items: sections.flatMap((section) => section.items),
    searchItems: buildMailPaletteSearchItems({
      timezone: settings?.timezone,
      hasLists: Boolean(listsHref),
    }),
    open,
    atList: currentView === "main",
    openItem: (item) => goForward(item.id as MailPaletteView),
    showList: () => dispatchChrome({ type: "showMain" }),
    beside,
  });

  return {
    chrome,
    currentView,
    localSettings,
    privateSearchIndex,
    session,
    sessionLoading,
    accountImage,
    hasPasswordAccount,
    busy,
    mailboxes,
    labels,
    onCreateMailbox,
    onDeleteMailbox,
    onRenameMailbox,
    onReorderMailboxes,
    onCreateLabel,
    onUpdateLabel,
    onDeleteLabel,
    goForward,
    goBack,
    updateSetting,
    handleDeleteAccount,
    handleChangePassword,
    handleUpdateProfile,
    sections,
    paletteList,
  };
}
