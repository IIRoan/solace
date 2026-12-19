"use client";

import { useEffect, useReducer, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2, Mail } from "lucide-react";
import {
  summarizeLinkedAuthAccounts,
  parseWorkingDays,
  type UserSettings,
} from "@workspace/calendar-core";
import { useIsMobile } from "@workspace/ui/hooks";
import { useSession } from "@/lib/auth-client";
import { CALENDAR_HOME_PATH, MAIL_HOME_PATH } from "@/lib/app-routes";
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
import { PaletteBesidePanes } from "@/components/command-palette/palette-beside";
import {
  PaletteButton,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { RiftboundSettings } from "@/components/command-palette/riftbound-settings";
import { CommandPaletteSettingsList } from "@/components/command-palette/settings-list";
import { TimeRegionSettings } from "@/components/command-palette/time-region-settings";
import { TransitionContainer } from "@/components/command-palette/transition-container";
import { MailSignaturesPanel } from "@/components/mail/mail-signatures-panel";
import { MailTemplatesPanel } from "@/components/mail/mail-templates-panel";
import { TrustedSendersPanel } from "@/components/mail/trusted-senders-panel";
import { GeneralSettings } from "./general-settings";
import {
  ListsPreferencesSettingsView,
  ListsSharingSettingsView,
} from "./lists-settings-views";
import { MailReadingSettings } from "./mail-reading-settings";
import { MailWritingSettings } from "./mail-writing-settings";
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

function backLinkLabel(href: string): string {
  if (href.startsWith("/mail")) return "Mail";
  if (href.startsWith("/lists")) return "Lists";
  if (href.startsWith("/home")) return "Home";
  return "Calendar";
}

function MailAutoReplyStandaloneView({ goBack }: { goBack: () => void }) {
  return (
    <PaletteView
      title="Auto-reply"
      subtitle="Reply automatically while you're away."
      onBack={goBack}
    >
      <div className="mt-5">
        <PaletteSettingRow
          icon={Mail}
          boxedIcon
          label="Manage auto-reply in Mail"
          description="Auto-reply syncs directly with your mail server session."
        >
          <Link
            href={`${MAIL_HOME_PATH}?palette=auto-reply`}
            className="inline-flex h-[30px] items-center rounded-[8px] bg-muted px-3 text-[13px] font-medium text-foreground ring-1 ring-inset ring-border outline-none transition-colors hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-foreground/[0.12]"
          >
            Open in Mail
          </Link>
        </PaletteSettingRow>
      </div>
    </PaletteView>
  );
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
  const isMobile = useIsMobile();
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
  const goBack = () => {
    setNavHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : ["main"]));
  };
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

  const updateSetting = async <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => {
    if (!localSettings || busy.saving) return;
    const previous = localSettings;
    const next = { ...localSettings, [key]: value };
    setLocalSettings(next);
    dispatchBusy({ type: "setSaving", value: true });
    const result = await persistSettingsUpdate({ updateSettings, next });
    if (!result.ok) setLocalSettings(previous);
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleReset = async () => {
    dispatchBusy({ type: "setSaving", value: true });
    await persistSettingsReset({ resetSettings });
    dispatchBusy({ type: "setSaving", value: false });
  };

  const handleDeleteAccount = async () => {
    dispatchBusy({ type: "setDeletingAccount", value: true });
    const result = await persistAccountDeletion({ queryClient });
    if (result.ok) {
      router.replace("/");
    }
    dispatchBusy({ type: "setDeletingAccount", value: false });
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
          accountEmail={session?.user?.email ?? null}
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
          initialEditCalendarId={activeSubscriptionEditCalendarId}
        />
      );
    }

    if (view === "mail-writing") {
      return (
        <MailWritingSettings
          goBack={goBack}
          onOpenSignatures={() => goForward("mail-signatures")}
          onOpenTemplates={() => goForward("mail-templates")}
        />
      );
    }

    if (view === "mail-signatures") {
      return <MailSignaturesPanel goBack={goBack} identities={[]} />;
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

    if (view === "mail-auto-reply") {
      return <MailAutoReplyStandaloneView goBack={goBack} />;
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
      const idx = rootItems.findIndex((item) => item.id === "general");
      if (idx >= 0) paletteList.highlight(idx);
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

  if (beside) {
    const pageOpen = currentView !== "main";
    const highlighted = paletteList.highlighted;
    const detailView = pageOpen ? currentView : highlighted?.targetView;
    return (
      <div className="grid h-dvh w-full grid-cols-[272px_minmax(0,1fr)] overflow-hidden bg-background">
        <PaletteBesidePanes
          list={
            <CommandPaletteSettingsList
              list={paletteList}
              listRef={paletteList.listRef}
              inputRef={paletteList.inputRef}
              sections={sections}
              beside
              user={sidebarUser}
              topBar={backControl}
            />
          }
          nested={pageOpen}
          detailKey={detailView ?? "none"}
          detailRef={paletteList.detailRef}
          detail={detailView ? renderDetailView(detailView) : null}
        />
      </div>
    );
  }

  // Mobile: full-height root settings list, pushing into a rounded raised sheet for any section.
  return (
    <div className="flex min-h-dvh flex-col bg-background [--palette-view-height:100%] [--palette-view-max-height:100%]">
      {currentView === "main" ? (
        <CommandPaletteSettingsList
          list={paletteList}
          listRef={paletteList.listRef}
          inputRef={paletteList.inputRef}
          sections={sections}
          beside={false}
          user={sidebarUser}
          topBar={
            <div className="flex h-10 items-center justify-between">
              {backControl}
              <Link
                href={backHref}
                className="text-[15px] font-medium text-accent outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Done
              </Link>
            </div>
          }
        />
      ) : (
        <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-[26px] bg-card shadow-[var(--shadow-border)]">
          <TransitionContainer
            viewKey={currentView}
            fill={isMobile}
            navigationDepth={navHistory.length}
          >
            {renderDetailView(currentView)}
          </TransitionContainer>
        </div>
      )}
    </div>
  );
}
