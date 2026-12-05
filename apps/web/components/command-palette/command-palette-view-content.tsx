"use client";

import type { UserSettings } from "@/lib/types/calendar";
import { parseWorkingDays } from "@/lib/calendar-view-model";
import type { UseCommandPaletteListResult } from "@/hooks/use-command-palette-list";
import { PasskeySettings } from "../passkey-settings";
import { SubscriptionManagement } from "../subscription-management";
import { CalendarManager } from "../calendar-manager";
import { CategoryManager } from "../category-manager";
import { AppearanceSettings } from "./appearance-settings";
import { NotificationSettings } from "./notification-settings";
import { TimeRegionSettings } from "./time-region-settings";
import { RiftboundSettings } from "./riftbound-settings";
import { SpecialSettings } from "./special-settings";
import { CalendarDefaultsSettings } from "./calendar-defaults-settings";
import { AccountSettings } from "./account-settings";
import { SecuritySettings } from "./security-settings";
import { InviteSettings } from "./invite-settings";
import type { PaletteView } from "./constants";
import { CommandPaletteSettingsList } from "./settings-list";
import { Settings } from "lucide-react";
import { PaletteViewHeader } from "./palette-ui";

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
  paletteList: UseCommandPaletteListResult;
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
    return <CommandPaletteSettingsList list={paletteList} listRef={paletteList.listRef} inputRef={paletteList.inputRef} />;
  }

  if (currentView === "appearance") {
    return (
      <AppearanceSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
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

  if (currentView === "time-region" || currentView === "timezone") {
    return (
      <TimeRegionSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        goForward={goForward}
        currentView={currentView}
      />
    );
  }

  if (currentView === "special") {
    return <SpecialSettings goBack={goBack} goForward={goForward} />;
  }

  if (currentView === "riftbound") return <RiftboundSettings goBack={goBack} />;

  if (currentView === "calendar-defaults") {
    return (
      <CalendarDefaultsSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        workingDaysList={workingDaysList}
      />
    );
  }

  if (currentView === "account") {
    return (
      <AccountSettings
        goBack={goBack}
        saving={saving}
        handleReset={handleReset}
        deletingAccount={deletingAccount}
        handleDeleteAccount={handleDeleteAccount}
        accountName={accountName}
        accountEmail={accountEmail}
        accountImage={accountImage}
        sessionLoading={sessionLoading}
        changingPassword={changingPassword}
        hasPasswordAccount={hasPasswordAccount}
        handleChangePassword={handleChangePassword}
        updatingProfile={updatingProfile}
        handleUpdateProfile={handleUpdateProfile}
        onOpenInvites={() => goForward("invites")}
        onOpenSecurity={() => goForward("security")}
      />
    );
  }

  if (currentView === "security") {
    return (
      <SecuritySettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        goForward={goForward}
        hasPasswordAccount={hasPasswordAccount}
        changingPassword={changingPassword}
        handleChangePassword={handleChangePassword}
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

  return (
    <div className="flex flex-col">
      <PaletteViewHeader title="Settings" onBack={goBack} />
      <div className="flex-1 overflow-y-auto p-1">
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-md">
          <Settings className="size-4 text-muted-foreground shrink-0" />
          <span className="text-sm text-muted-foreground">This section is coming soon</span>
        </div>
      </div>
    </div>
  );
}
