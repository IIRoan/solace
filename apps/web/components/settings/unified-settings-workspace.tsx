"use client";

import { useEffect, useReducer, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2 } from "lucide-react";
import {
  summarizeLinkedAuthAccounts,
  parseWorkingDays,
  type UserSettings,
} from "@workspace/calendar-core";
import { useSession } from "@/lib/auth-client";
import { CALENDAR_HOME_PATH } from "@/lib/app-routes";
import { useCommandPaletteList } from "@/hooks/use-command-palette-list";
import { useEventTrash } from "@/hooks/use-event-trash";
import { useLinkedAuthAccounts } from "@/hooks/use-linked-auth-accounts";
import { useListsHref } from "@/hooks/use-lists";
import { usePaletteBeside } from "@/hooks/use-palette-beside";
import { useSettings } from "@/hooks/use-settings";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { CalendarManager } from "@/components/calendar-manager";
import { CategoryManager } from "@/components/category-manager";
import { PasskeySettings } from "@/components/passkey-settings";
import { SubscriptionManagement } from "@/components/subscription-management";
import {
  persistAccountDeletion,
  persistPasswordChange,
  persistProfileUpdate,
  persistSettingsReset,
  persistSettingsUpdate,
} from "@/components/command-palette/command-palette-actions";
import {
  initialBusyState,
  paletteBusyReducer,
} from "@/components/command-palette/command-palette-ui-state";
import { CalendarDefaultsSettings } from "@/components/command-palette/calendar-defaults-settings";
import { InviteSettings } from "@/components/command-palette/invite-settings";
import { NotificationSettings } from "@/components/command-palette/notification-settings";
import { SettingsPanes } from "./settings-panes";
import {
  PaletteButton,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { RiftboundSettings } from "@/components/command-palette/riftbound-settings";
import { CommandPaletteSettingsList } from "@/components/command-palette/settings-list";
import { TimeRegionSettings } from "@/components/command-palette/time-region-settings";
import { MailTemplatesPanel } from "@/components/mail/mail-templates-panel";
import { TrustedSendersPanel } from "@/components/mail/trusted-senders-panel";
import { GeneralSettings } from "./general-settings";
import {
  ListsPreferencesSettingsView,
  ListsSharingSettingsView,
} from "./lists-settings-views";
import { MailReadingSettings } from "./mail-reading-settings";
import { ConnectedMailSettings } from "./connected-mail-settings";
import { PrivacySecuritySettings } from "./privacy-security-settings";
import {
  buildUnifiedSettingsSearchItems,
  buildUnifiedSettingsSections,
  type UnifiedSettingsView,
} from "./unified-settings-nav";

const CALENDAR_MANAGER_VIEWS = new Set<UnifiedSettingsView>([
  "calendars",
  "calendar-create",
  "calendar-edit",
  "trash",
]);

const SUBSCRIPTION_VIEWS = new Set<UnifiedSettingsView>([
  "subscriptions",
  "subscriptions-add-feed",
  "subscriptions-holidays",
  "subscriptions-import-ics",
  "subscriptions-edit",
]);

function previousPage(history: UnifiedSettingsView[]): UnifiedSettingsView[] {
  return history.length > 1 ? history.slice(0, -1) : ["main"];
}

function backLinkLabel(href: string): string {
  if (href.startsWith("/mail")) return "Mail";
  if (href.startsWith("/lists")) return "Lists";
  if (href.startsWith("/home")) return "Home";
  return "Calendar";
}

/** Full-viewport Design 04 Settings page (`/settings`) with unified Solace, Calendar, Mail, and Lists sections. */
export function UnifiedSettingsWorkspace({
  initialSection = "general",
  backHref = CALENDAR_HOME_PATH,
  onClose,
}: {
  initialSection?: UnifiedSettingsView;
  backHref?: string;
  onClose?: () => void;
}) {
  const beside = usePaletteBeside();
  const router = useRouter();
  const { calendars } = useSharedCalendarData();
  const { trash } = useEventTrash();
  const listsHref = useListsHref();
  const { settings, loading, updateSettings, resetSettings } = useSettings();
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionLoading } = useSession();
  const accountsQuery = useLinkedAuthAccounts();

  const [navHistory, setNavHistory] = useState<UnifiedSettingsView[]>(() =>
    initialSection !== "general" && !beside
      ? ["main", initialSection]
      : ["main"],
  );
  const [subscriptionEditCalendarId, setSubscriptionEditCalendarId] = useState<
    string | undefined
  >(undefined);
  const [busy, dispatchBusy] = useReducer(paletteBusyReducer, initialBusyState);
  const [localSettings, setLocalSettings] = useState<UserSettings | null>(null);

  const currentView = navHistory[navHistory.length - 1] ?? "main";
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
      if (!cancelled) setLocalSettings(settings);
    });
    return () => {
      cancelled = true;
    };
  }, [settings]);

  const sections = buildUnifiedSettingsSections({
    calendarCount: calendars.length,
    trashCount: trash.data?.length ?? 0,
    hasLists: Boolean(listsHref),
  });
  const rootItems = sections.flatMap((section) => section.items);
  const searchItems = buildUnifiedSettingsSearchItems(sections);

  const goForward = (next: UnifiedSettingsView) => {
    setNavHistory((prev) => [...prev, next]);
  };
  const goBack = () => setNavHistory(previousPage);
  const showMain = () => setNavHistory(["main"]);

  const paletteList = useCommandPaletteList({
    items: rootItems,
    searchItems,
    open: true,
    atList: currentView === "main",
    openItem: (item) => goForward(item.targetView),
    showList: showMain,
    beside,
    initialSelectedId: initialSection,
  });

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      paletteList.onEscape(event);
      if (event.defaultPrevented) return;
      if (currentView !== "main") setNavHistory(previousPage);
      else if (onClose) onClose();
      else router.push(backHref);
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [currentView, onClose, router, backHref, paletteList]);

  const updateSetting = async <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => {
    if (!localSettings || busy.saving) return;
    const previous = localSettings;
    const next = { ...localSettings, [key]: value };
    setLocalSettings(next);
    dispatchBusy({ type: "setSaving", value: true });
    const result = await persistSettingsUpdate({ updateSettings, key, value });
    if (!result.ok) setLocalSettings(previous);
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleReset = async () => {
    dispatchBusy({ type: "setSaving", value: true });
    await persistSettingsReset({ resetSettings });
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleDeleteAccount = async (password: string) => {
    dispatchBusy({ type: "setDeletingAccount", value: true });
    await persistAccountDeletion({
      queryClient,
      userId: session?.user?.id ?? null,
      email: session?.user?.email ?? null,
      password,
    }).finally(() =>
      dispatchBusy({ type: "setDeletingAccount", value: false }),
    );
  };

  const handleChangePassword = async (input: {
    currentPassword: string;
    newPassword: string;
  }) => {
    const sessionUserId = session?.user?.id;
    const sessionEmail = session?.user?.email;
    if (!sessionUserId || !sessionEmail) {
      throw new Error("Your session is unavailable. Reload the page and try again.");
    }
    dispatchBusy({ type: "setChangingPassword", value: true });
    const result = await persistPasswordChange({
      sessionUserId,
      email: sessionEmail,
      ...input,
    });
    dispatchBusy({ type: "setChangingPassword", value: false });
    if (result.ok === false) throw result.error;
  };

  const handleUpdateProfile = async (input: { image: string | null }) => {
    dispatchBusy({ type: "setUpdatingProfile", value: true });
    const result = await persistProfileUpdate({ ...input, queryClient });
    if (result.ok) {
      dispatchBusy({ type: "setLocalImageOverride", value: result.image });
    }
    dispatchBusy({ type: "setUpdatingProfile", value: false });
    if (result.ok === false) throw result.error;
  };

  if (loading || !localSettings) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
      </div>
    );
  }

  const workingDaysList = parseWorkingDays(localSettings.workingDays);
  const activeSubscriptionEditCalendarId = currentView.startsWith("subscriptions")
    ? subscriptionEditCalendarId
    : undefined;

  const renderDetailView = (view: UnifiedSettingsView) => {
    if (view === "general") {
      return (
        <GeneralSettings
          localSettings={localSettings}
          updateSetting={updateSetting}
          goBack={goBack}
          onOpenTimezone={() => goForward("timezone")}
          onOpenInvites={() => goForward("invites")}
          accountName={session?.user?.name}
          accountEmail={session?.user?.email}
          accountImage={accountImage}
          sessionLoading={sessionLoading}
          updatingProfile={busy.updatingProfile}
          handleUpdateProfile={handleUpdateProfile}
          saving={busy.saving}
          handleReset={handleReset}
        />
      );
    }

    if (view === "timezone") {
      return (
        <TimeRegionSettings
          localSettings={localSettings}
          updateSetting={updateSetting}
          goBack={goBack}
          goForward={(next) => goForward(next as UnifiedSettingsView)}
          currentView="timezone"
        />
      );
    }

    if (view === "invites") {
      return <InviteSettings goBack={goBack} />;
    }

    if (view === "notifications") {
      return (
        <NotificationSettings
          localSettings={localSettings}
          updateSetting={updateSetting}
          goBack={goBack}
        />
      );
    }

    if (view === "privacy") {
      return (
        <PrivacySecuritySettings
          open
          goBack={goBack}
          onOpenPasskeys={() => goForward("passkeys")}
          hasPasswordAccount={hasPasswordAccount}
          changingPassword={busy.changingPassword}
          handleChangePassword={handleChangePassword}
          deletingAccount={busy.deletingAccount}
          handleDeleteAccount={handleDeleteAccount}
        />
      );
    }

    if (view === "passkeys") {
      return <PasskeySettings open onBack={goBack} />;
    }

    if (view === "calendar") {
      return (
        <CalendarDefaultsSettings
          localSettings={localSettings}
          updateSetting={updateSetting}
          goBack={goBack}
          workingDaysList={workingDaysList}
          onOpenRiftbound={() => goForward("riftbound")}
        />
      );
    }

    if (view === "riftbound") {
      return <RiftboundSettings goBack={goBack} />;
    }

    if (CALENDAR_MANAGER_VIEWS.has(view)) {
      return (
        <CalendarManager
          onBack={goBack}
          onGoToSubscriptions={(calendarId?: string) => {
            setSubscriptionEditCalendarId(calendarId);
            goForward(calendarId ? "subscriptions-edit" : "subscriptions");
          }}
          currentView={view as "calendars" | "calendar-create" | "calendar-edit" | "trash"}
          onNavigateTo={(next) => goForward(next as UnifiedSettingsView)}
        />
      );
    }

    if (
      view === "categories" ||
      view === "category-create" ||
      view === "category-edit"
    ) {
      return (
        <CategoryManager
          currentView={view}
          onBack={goBack}
          onNavigateTo={(next) => goForward(next as UnifiedSettingsView)}
        />
      );
    }

    if (SUBSCRIPTION_VIEWS.has(view)) {
      return (
        <SubscriptionManagement
          open
          onBack={goBack}
          currentView={view as "subscriptions" | "subscriptions-add-feed" | "subscriptions-holidays" | "subscriptions-import-ics" | "subscriptions-edit"}
          onNavigateTo={(next) => goForward(next as UnifiedSettingsView)}
          fromCalendars={navHistory.at(-2) === "main" && beside
            ? paletteList.highlighted?.targetView === "calendars"
            : navHistory.at(-2) === "calendars"}
          initialEditCalendarId={activeSubscriptionEditCalendarId}
        />
      );
    }

    if (
      view === "mail-writing" ||
      view === "mail-signatures" ||
      view === "mail-senders" ||
      view === "mail-rules" ||
      view === "mail-auto-reply" ||
      view === "mail-masked-addresses"
    ) {
      return (
        <ConnectedMailSettings
          view={view}
          goBack={goBack}
          goForward={goForward}
          timezone={localSettings?.timezone}
        />
      );
    }

    if (view === "mail-templates") {
      return <MailTemplatesPanel goBack={goBack} />;
    }

    if (view === "mail-reading") {
      return (
        <MailReadingSettings
          goBack={goBack}
          onOpenTrustedSenders={() => goForward("mail-trusted-senders")}
        />
      );
    }

    if (view === "mail-trusted-senders") {
      return (
        <PaletteView title="Trusted senders" backLabel="Reading" onBack={goBack}>
          <TrustedSendersPanel />
        </PaletteView>
      );
    }

    if (view === "lists") {
      return <ListsPreferencesSettingsView goBack={goBack} />;
    }

    if (view === "lists-sharing") {
      return <ListsSharingSettingsView goBack={goBack} />;
    }

    return null;
  };

  const sidebarUser = {
    name: session?.user?.name,
    email: session?.user?.email,
    image: accountImage,
    onProfileClick: () => {
      paletteList.search("");
      if (!beside) goForward("general");
    },
  };

  const backControl = onClose ? (
    <PaletteButton variant="ghost" onClick={onClose} className="-ml-2 h-7 px-2">
      <ChevronLeft className="size-4" />
      Done
    </PaletteButton>
  ) : (
    <Link
      href={backHref}
      className="-ml-2 inline-flex h-7 items-center gap-1 rounded-[8px] px-2 pl-1 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronLeft className="size-4" />
      <span>{backLinkLabel(backHref)}</span>
    </Link>
  );

  const detailView = currentView === "main" ? paletteList.highlighted?.targetView : currentView;
  return (
    <SettingsPanes
      beside={beside}
      depth={navHistory.length}
      list={
        <CommandPaletteSettingsList
          list={paletteList}
          listRef={paletteList.listRef}
          inputRef={paletteList.inputRef}
          sections={sections}
          beside={beside}
          user={sidebarUser}
          topBar={backControl}
        />
      }
      detailKey={detailView ?? "none"}
      detailRef={paletteList.detailRef}
      detail={detailView ? renderDetailView(detailView) : null}
    />
  );
}
