"use client";

import Link from "next/link";
import { Mail, Settings } from "lucide-react";
import { type UserSettings, parseWorkingDays } from "@workspace/calendar-core";
import { MAIL_HOME_PATH } from "@/lib/app-routes";
import type { UseCommandPaletteListResult } from "@/hooks/use-command-palette-list";
import { PasskeySettings } from "@/components/passkey-settings";
import { SubscriptionManagement } from "@/components/subscription-management";
import { CalendarManager } from "@/components/calendar-manager";
import { CategoryManager } from "@/components/category-manager";
import { NotificationSettings } from "./notification-settings";
import { TimeRegionSettings } from "./time-region-settings";
import { RiftboundSettings } from "./riftbound-settings";
import { SpecialSettings } from "./special-settings";
import { CalendarDefaultsSettings } from "./calendar-defaults-settings";
import { InviteSettings } from "./invite-settings";
import type { PaletteView } from "./constants";
import {
  CommandPaletteSettingsList,
  type SettingsListSection,
  type SettingsSidebarUser,
} from "./settings-list";
import {
  PaletteSettingRow,
  PaletteView as SheetView,
  PaletteViewHeader,
} from "./palette-ui";
import { GeneralSettings } from "@/components/settings/general-settings";
import { PrivacySecuritySettings } from "@/components/settings/privacy-security-settings";
import { MailWritingSettings } from "@/components/settings/mail-writing-settings";
import { MailReadingSettings } from "@/components/settings/mail-reading-settings";
import {
  ListsPreferencesSettingsView,
  ListsSharingSettingsView,
} from "@/components/settings/lists-settings-views";
import type { UnifiedSettingsNavItem } from "@/components/settings/unified-settings-nav";
import { MailSignaturesPanel } from "@/components/mail/mail-signatures-panel";
import { MailTemplatesPanel } from "@/components/mail/mail-templates-panel";
import { TrustedSendersPanel } from "@/components/mail/trusted-senders-panel";

const CALENDAR_MANAGER_VIEWS = new Set<PaletteView>([
  "calendars",
  "calendar-create",
  "calendar-edit",
  "trash",
]);

const SUBSCRIPTION_VIEWS = new Set<PaletteView>([
  "subscriptions",
  "subscriptions-add-feed",
  "subscriptions-holidays",
  "subscriptions-import-ics",
  "subscriptions-edit",
]);

type CommandPaletteViewContentProps = {
  open: boolean;
  currentView: PaletteView;
  localSettings: UserSettings;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => void;
  goBack: () => void;
  goForward: (
    next: PaletteView,
    options?: { preservePasskeyAddMode?: boolean },
  ) => void;
  paletteList: UseCommandPaletteListResult<UnifiedSettingsNavItem>;
  sections: SettingsListSection<UnifiedSettingsNavItem>[];
  sidebarUser?: SettingsSidebarUser;
  onClose?: () => void;
  saving: boolean;
  handleReset: () => void;
  deletingAccount: boolean;
  handleDeleteAccount: () => void;
  accountName?: string | null;
  accountEmail?: string | null;
  accountImage: string | null;
  sessionLoading: boolean;
  changingPassword: boolean;
  hasPasswordAccount: boolean;
  handleChangePassword: (input: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
  updatingProfile: boolean;
  handleUpdateProfile: (input: { image: string | null }) => Promise<void>;
  passkeyAddMode: boolean;
  setSubscriptionEditCalendarId: (calendarId: string | undefined) => void;
  activeSubscriptionEditCalendarId: string | undefined;
};

export function CommandPaletteViewContent({
  open,
  currentView,
  localSettings,
  updateSetting,
  goBack,
  goForward,
  paletteList,
  sections,
  sidebarUser,
  onClose,
  saving,
  handleReset,
  deletingAccount,
  handleDeleteAccount,
  accountName,
  accountEmail,
  accountImage,
  sessionLoading,
  changingPassword,
  hasPasswordAccount,
  handleChangePassword,
  updatingProfile,
  handleUpdateProfile,
  passkeyAddMode,
  setSubscriptionEditCalendarId,
  activeSubscriptionEditCalendarId,
}: CommandPaletteViewContentProps) {
  const workingDaysList = parseWorkingDays(localSettings.workingDays);

  if (currentView === "main") {
    return (
      <CommandPaletteSettingsList
        list={paletteList}
        listRef={paletteList.listRef}
        inputRef={paletteList.inputRef}
        sections={sections}
        user={sidebarUser}
        onDone={onClose}
      />
    );
  }

  if (
    currentView === "general" ||
    currentView === "appearance" ||
    currentView === "time-region" ||
    currentView === "account"
  ) {
    return (
      <GeneralSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        onOpenTimezone={() => goForward("timezone")}
        onOpenInvites={() => goForward("invites")}
        accountName={accountName}
        accountEmail={accountEmail}
        accountImage={accountImage}
        sessionLoading={sessionLoading}
        updatingProfile={updatingProfile}
        handleUpdateProfile={handleUpdateProfile}
        saving={saving}
        handleReset={handleReset}
      />
    );
  }

  if (currentView === "timezone") {
    return (
      <TimeRegionSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        goForward={(view) => goForward(view as PaletteView)}
        currentView="timezone"
      />
    );
  }

  if (currentView === "notifications") {
    return (
      <NotificationSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
      />
    );
  }

  if (currentView === "privacy" || currentView === "security") {
    return (
      <PrivacySecuritySettings
        open={open}
        goBack={goBack}
        onOpenPasskeys={() => goForward("passkeys")}
        hasPasswordAccount={hasPasswordAccount}
        changingPassword={changingPassword}
        handleChangePassword={handleChangePassword}
        deletingAccount={deletingAccount}
        accountEmail={accountEmail ?? null}
        handleDeleteAccount={handleDeleteAccount}
      />
    );
  }

  if (currentView === "passkeys") {
    return (
      <PasskeySettings
        open={open}
        onBack={() => goBack()}
        startInAddMode={passkeyAddMode}
      />
    );
  }

  if (currentView === "calendar" || currentView === "calendar-defaults") {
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

  if (currentView === "special") {
    return <SpecialSettings goBack={goBack} goForward={goForward} />;
  }

  if (currentView === "riftbound") return <RiftboundSettings goBack={goBack} />;

  if (currentView === "invites") {
    return <InviteSettings goBack={goBack} />;
  }

  if (CALENDAR_MANAGER_VIEWS.has(currentView)) {
    return (
      <CalendarManager
        onBack={goBack}
        onGoToSubscriptions={(calendarId?: string) => {
          setSubscriptionEditCalendarId(calendarId);
          if (calendarId) {
            goForward("subscriptions-edit");
          } else {
            goForward("subscriptions");
          }
        }}
        currentView={currentView}
        onNavigateTo={goForward}
      />
    );
  }

  if (
    currentView === "categories" ||
    currentView === "category-create" ||
    currentView === "category-edit"
  ) {
    return (
      <CategoryManager
        currentView={currentView}
        onBack={goBack}
        onNavigateTo={goForward}
      />
    );
  }

  if (SUBSCRIPTION_VIEWS.has(currentView)) {
    return (
      <SubscriptionManagement
        open={open}
        onBack={goBack}
        currentView={currentView}
        onNavigateTo={goForward}
        initialEditCalendarId={activeSubscriptionEditCalendarId}
      />
    );
  }

  if (currentView === "mail-writing") {
    return (
      <MailWritingSettings
        goBack={goBack}
        onOpenSignatures={() => goForward("mail-signatures")}
        onOpenTemplates={() => goForward("mail-templates")}
      />
    );
  }

  if (currentView === "mail-signatures") {
    return <MailSignaturesPanel goBack={goBack} identities={[]} />;
  }

  if (currentView === "mail-templates") {
    return <MailTemplatesPanel goBack={goBack} />;
  }

  if (currentView === "mail-reading") {
    return (
      <MailReadingSettings
        goBack={goBack}
        onOpenTrustedSenders={() => goForward("mail-trusted-senders")}
      />
    );
  }

  if (currentView === "mail-trusted-senders") {
    return (
      <SheetView title="Trusted senders" backLabel="Reading" onBack={goBack}>
        <TrustedSendersPanel />
      </SheetView>
    );
  }

  if (currentView === "mail-auto-reply") {
    return (
      <SheetView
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
              onClick={onClose}
              className="inline-flex h-[30px] items-center rounded-[8px] bg-muted px-3 text-[13px] font-medium text-foreground outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
            >
              Open in Mail
            </Link>
          </PaletteSettingRow>
        </div>
      </SheetView>
    );
  }

  if (currentView === "lists") {
    return <ListsPreferencesSettingsView goBack={goBack} />;
  }

  if (currentView === "lists-sharing") {
    return <ListsSharingSettingsView goBack={goBack} />;
  }

  return (
    <div className="flex flex-col">
      <PaletteViewHeader title="Settings" onBack={goBack} />
      <div className="flex-1 overflow-y-auto p-1">
        <div className="flex items-center gap-3 rounded-md px-3 py-2.5">
          <Settings className="size-4 shrink-0 text-muted-foreground" />
          <span className="text-sm text-muted-foreground">This section is coming soon</span>
        </div>
      </div>
    </div>
  );
}
