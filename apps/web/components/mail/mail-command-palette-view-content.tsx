"use client";

import type { ComponentType } from "react";
import { KeyRound, Monitor, Moon, Shield, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import type { UserSettings } from "@workspace/calendar-core";
import type { JmapIdentity, JmapMailbox, LabelDef } from "@/lib/mail/types";
import { AccountSettings } from "@/components/command-palette/account-settings";
import { InviteSettings } from "@/components/command-palette/invite-settings";
import { NotificationSettings } from "@/components/command-palette/notification-settings";
import { PasswordSection } from "@/components/command-palette/password-section";
import { PrivateSearchIndexToggle } from "@/components/command-palette/private-search-index-toggle";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import { TimeRegionSettings } from "@/components/command-palette/time-region-settings";
import { PasskeySettings } from "@/components/passkey-settings";
import { useMailComposeSettings } from "@/lib/mail/compose-settings";
import { ComposeSettingsPanel } from "./compose-settings-panel";
import { ContactsSettingsPanel } from "./contacts-settings-panel";
import type { MailPaletteItem } from "./mail-command-palette-items";
import type { UseCommandPaletteListResult } from "@/hooks/use-command-palette-list";
import { CommandPaletteSettingsList, type SettingsListSection, type SettingsSidebarUser } from "@/components/command-palette/settings-list";
import { GeneralSettings } from "@/components/settings/general-settings";
import { PrivacySecuritySettings } from "@/components/settings/privacy-security-settings";
import { MailWritingSettings } from "@/components/settings/mail-writing-settings";
import { MailReadingSettings } from "@/components/settings/mail-reading-settings";
import {
  ListsPreferencesSettingsView,
  ListsSharingSettingsView,
} from "@/components/settings/lists-settings-views";
import type { MailPaletteView } from "./mail-command-palette-ui-state";
import { MailDisplaySettingsPanel } from "./mail-display-settings-panel";
import { MailListSettingsPanel } from "./mail-list-settings-panel";
import { MailSettingsHub } from "./mail-settings-hub";
import { MailTemplatesPanel } from "./mail-templates-panel";
import { MailSignaturesPanel } from "./mail-signatures-panel";
import { VacationReplySettingsPanel } from "./vacation-reply-settings-panel";
import { ScheduledSendsPanel } from "./scheduled-sends-panel";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { TrustedSendersPanel } from "./trusted-senders-panel";
import { MailboxManager } from "./mailbox-manager";
import { LabelManager } from "./label-manager";
import {
  PaletteNavRow,
  PaletteSection,
  PaletteView,
} from "@/components/command-palette/palette-ui";

type PrivateSearchIndexControls = {
  enabled: boolean;
  enable: () => void;
  disable: () => void;
};

type PasswordValues = {
  currentPassword: string;
  newPassword: string;
};

export type MailCommandPaletteViewContentProps = {
  open: boolean;
  currentView: MailPaletteView;
  paletteList: UseCommandPaletteListResult<MailPaletteItem>;
  sections: SettingsListSection<MailPaletteItem>[];
  sidebarUser?: SettingsSidebarUser;
  onClose?: () => void;
  goBack: () => void;
  goForward: (
    view: MailPaletteView,
    options?: { passkeyAddMode?: boolean },
  ) => void;
  localSettings: UserSettings | null;
  updateSetting: <K extends keyof UserSettings>(
    key: K,
    value: UserSettings[K],
  ) => Promise<void>;
  passkeyAddMode: boolean;
  privateSearchIndex: PrivateSearchIndexControls;
  sessionName?: string | null;
  sessionEmail?: string | null;
  accountImage: string | null;
  sessionLoading: boolean;
  deletingAccount: boolean;
  changingPassword: boolean;
  updatingProfile: boolean;
  hasPasswordAccount: boolean;
  handleDeleteAccount: () => void;
  handleChangePassword: (values: PasswordValues) => Promise<void>;
  handleUpdateProfile: (values: { image: string | null }) => Promise<void>;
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
  mailConnection: MailConnection | null;
  identities: JmapIdentity[];
  userId: string | null;
};

function MailAppearanceView({ goBack }: { goBack: () => void }) {
  const { theme, setTheme } = useTheme();
  const currentTheme =
    theme === "light" || theme === "dark" || theme === "system"
      ? theme
      : "system";
  const themeOptions = [
    { value: "light" as const, icon: Sun, label: "Light" },
    { value: "dark" as const, icon: Moon, label: "Dark" },
    { value: "system" as const, icon: Monitor, label: "System" },
  ];

  return (
    <PaletteView title="Appearance" onBack={goBack}>
      <PaletteSection label="Theme on this device">
        {themeOptions.map((item) => (
          <PaletteNavRow
            key={item.value}
            icon={item.icon}
            label={item.label}
            onClick={() => setTheme(item.value)}
            checked={currentTheme === item.value}
          />
        ))}
      </PaletteSection>
    </PaletteView>
  );
}

function MailSecurityView({
  goBack,
  goForward,
  privateSearchIndex,
  hasPasswordAccount,
  changingPassword,
  handleChangePassword,
}: {
  goBack: () => void;
  goForward: (
    view: MailPaletteView,
    options?: { passkeyAddMode?: boolean },
  ) => void;
  privateSearchIndex: PrivateSearchIndexControls;
  hasPasswordAccount: boolean;
  changingPassword: boolean;
  handleChangePassword: (values: PasswordValues) => Promise<void>;
}) {
  const { settings, updateSettings } = useMailComposeSettings();
  return (
    <PaletteView title="Security" onBack={goBack}>
      <PaletteSection label="Authentication">
        <PaletteNavRow
          icon={Shield}
          label="Passkeys"
          description="Manage passwordless authentication"
          onClick={() => goForward("passkeys", { passkeyAddMode: false })}
        />
      </PaletteSection>
      <PaletteSection label="Search">
        <PrivateSearchIndexToggle
          enabled={privateSearchIndex.enabled}
          onToggle={
            privateSearchIndex.enabled
              ? privateSearchIndex.disable
              : privateSearchIndex.enable
          }
        />
      </PaletteSection>
      <PaletteSection label="Signing">
        <SettingToggleRow
          icon={KeyRound}
          label="Sign messages with my key"
          description="Recipients can confirm a message came from you and was not changed. Messages to people outside Solace include your public key, so they can see its fingerprint."
          checked={settings.signOutgoingMail}
          onToggle={() =>
            updateSettings({ signOutgoingMail: !settings.signOutgoingMail })
          }
        />
      </PaletteSection>
      <PaletteSection label="Password">
        <PasswordSection
          hasPasswordAccount={hasPasswordAccount}
          changingPassword={changingPassword}
          handleChangePassword={handleChangePassword}
        />
      </PaletteSection>
    </PaletteView>
  );
}

export function MailCommandPaletteViewContent(
  props: MailCommandPaletteViewContentProps,
) {
  const { open, currentView, goBack, goForward, localSettings, updateSetting } =
    props;

  if (currentView === "main") {
    return (
      <CommandPaletteSettingsList
        list={props.paletteList}
        listRef={props.paletteList.listRef}
        inputRef={props.paletteList.inputRef}
        sections={props.sections}
        user={props.sidebarUser}
        onDone={props.onClose}
      />
    );
  }

  if (currentView === "general") {
    return (
      <GeneralSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        onOpenTimezone={() => goForward("timezone")}
        onOpenInvites={() => goForward("invites")}
        accountName={props.sessionName}
        accountEmail={props.sessionEmail}
        accountImage={props.accountImage}
        sessionLoading={props.sessionLoading}
        updatingProfile={props.updatingProfile}
        handleUpdateProfile={props.handleUpdateProfile}
      />
    );
  }

  if (currentView === "privacy") {
    return (
      <PrivacySecuritySettings
        open={open}
        goBack={goBack}
        onOpenPasskeys={() => goForward("passkeys", { passkeyAddMode: false })}
        hasPasswordAccount={props.hasPasswordAccount}
        changingPassword={props.changingPassword}
        handleChangePassword={props.handleChangePassword}
        deletingAccount={props.deletingAccount}
        accountEmail={props.sessionEmail ?? null}
        handleDeleteAccount={props.handleDeleteAccount}
        privateSearchIndexOverride={props.privateSearchIndex}
      />
    );
  }

  if (currentView === "mail-writing") {
    return (
      <MailWritingSettings
        goBack={goBack}
        identities={props.identities}
        onOpenSignatures={() => goForward("signatures")}
        onOpenTemplates={() => goForward("templates")}
      />
    );
  }

  if (currentView === "mail-reading") {
    return (
      <MailReadingSettings
        goBack={goBack}
        onOpenTrustedSenders={() => goForward("trusted-senders")}
      />
    );
  }

  if (currentView === "lists") {
    return <ListsPreferencesSettingsView goBack={goBack} />;
  }

  if (currentView === "lists-sharing") {
    return <ListsSharingSettingsView goBack={goBack} />;
  }

  if (currentView === "appearance") {
    return <MailAppearanceView goBack={goBack} />;
  }

  if (currentView === "time-region" || currentView === "timezone") {
    if (!localSettings) return null;
    return (
      <TimeRegionSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
        goForward={(view) => goForward(view as MailPaletteView)}
        currentView={currentView}
      />
    );
  }

  if (currentView === "notifications") {
    if (!localSettings) return null;
    return (
      <NotificationSettings
        localSettings={localSettings}
        updateSetting={updateSetting}
        goBack={goBack}
      />
    );
  }

  if (currentView === "security") {
    return (
      <MailSecurityView
        goBack={goBack}
        goForward={goForward}
        privateSearchIndex={props.privateSearchIndex}
        hasPasswordAccount={props.hasPasswordAccount}
        changingPassword={props.changingPassword}
        handleChangePassword={props.handleChangePassword}
      />
    );
  }

  if (currentView === "passkeys") {
    return (
      <PasskeySettings
        open={open}
        onBack={goBack}
        startInAddMode={props.passkeyAddMode}
      />
    );
  }

  if (currentView === "account") {
    return (
      <AccountSettings
        goBack={goBack}
        saving={false}
        handleReset={() => {}}
        deletingAccount={props.deletingAccount}
        handleDeleteAccount={props.handleDeleteAccount}
        accountName={props.sessionName}
        accountEmail={props.sessionEmail}
        accountImage={props.accountImage}
        sessionLoading={props.sessionLoading}
        changingPassword={props.changingPassword}
        hasPasswordAccount={props.hasPasswordAccount}
        handleChangePassword={props.handleChangePassword}
        updatingProfile={props.updatingProfile}
        handleUpdateProfile={props.handleUpdateProfile}
        onOpenInvites={() => goForward("invites")}
        onOpenSecurity={() => goForward("security")}
      />
    );
  }

  if (currentView === "invites") {
    return <InviteSettings goBack={goBack} />;
  }

  return (
    <MailPreferencesViewContent
      currentView={currentView}
      goBack={goBack}
      goForward={goForward}
      mailboxes={props.mailboxes}
      onCreateMailbox={props.onCreateMailbox}
      onDeleteMailbox={props.onDeleteMailbox}
      onRenameMailbox={props.onRenameMailbox}
      onReorderMailboxes={props.onReorderMailboxes}
      labels={props.labels}
      onCreateLabel={props.onCreateLabel}
      onUpdateLabel={props.onUpdateLabel}
      onDeleteLabel={props.onDeleteLabel}
      mailConnection={props.mailConnection}
      identities={props.identities}
      userId={props.userId}
      timezone={localSettings?.timezone}
    />
  );
}

const BACK_ONLY_PANELS: Partial<
  Record<
    MailPaletteView,
    ComponentType<{ goBack: () => void; identities: JmapIdentity[] }>
  >
> = {
  composing: ComposeSettingsPanel,
  templates: MailTemplatesPanel,
  signatures: MailSignaturesPanel,
  "mail-list": MailListSettingsPanel,
  contacts: ContactsSettingsPanel,
};

type MailPreferencesViewContentProps = Pick<
  MailCommandPaletteViewContentProps,
  | "currentView"
  | "goBack"
  | "goForward"
  | "mailboxes"
  | "onCreateMailbox"
  | "onDeleteMailbox"
  | "onRenameMailbox"
  | "onReorderMailboxes"
  | "labels"
  | "onCreateLabel"
  | "onUpdateLabel"
  | "onDeleteLabel"
  | "mailConnection"
  | "identities"
  | "userId"
> & { timezone?: string | null };

function MailPreferencesViewContent(props: MailPreferencesViewContentProps) {
  const { currentView, goBack, goForward } = props;

  if (currentView === "mail-settings") {
    return (
      <MailSettingsHub goBack={goBack} onNavigate={(view) => goForward(view)} />
    );
  }

  if (
    currentView === "mailboxes" ||
    currentView === "mailbox-create" ||
    currentView === "mailbox-edit"
  ) {
    return (
      <MailboxManager
        mailboxes={props.mailboxes}
        currentView={currentView}
        onBack={goBack}
        onNavigateTo={(view) => goForward(view as MailPaletteView)}
        onCreateMailbox={props.onCreateMailbox ?? (() => Promise.resolve())}
        onDeleteMailbox={props.onDeleteMailbox ?? (() => Promise.resolve())}
        onRenameMailbox={props.onRenameMailbox}
        onReorderMailboxes={props.onReorderMailboxes}
      />
    );
  }

  if (
    currentView === "labels" ||
    currentView === "label-create" ||
    currentView === "label-edit"
  ) {
    return (
      <LabelManager
        labels={props.labels}
        currentView={currentView}
        onBack={goBack}
        onNavigateTo={goForward}
        onCreateLabel={props.onCreateLabel}
        onUpdateLabel={props.onUpdateLabel}
        onDeleteLabel={props.onDeleteLabel}
      />
    );
  }

  if (currentView === "mail-display") {
    return (
      <MailDisplaySettingsPanel
        goBack={goBack}
        onOpenTrustedSenders={() => goForward("trusted-senders")}
      />
    );
  }

  if (currentView === "trusted-senders") {
    return (
      <PaletteView title="Trusted senders" backLabel="Reading" onBack={goBack}>
        <TrustedSendersPanel />
      </PaletteView>
    );
  }

  const Panel = BACK_ONLY_PANELS[currentView];
  if (Panel) {
    return <Panel goBack={goBack} identities={props.identities} />;
  }

  if (currentView === "auto-reply") {
    return (
      <VacationReplySettingsPanel
        goBack={goBack}
        connection={props.mailConnection}
        userId={props.userId}
        timezone={props.timezone}
      />
    );
  }

  if (currentView === "scheduled") {
    return (
      <ScheduledSendsPanel
        goBack={goBack}
        connection={props.mailConnection}
        userId={props.userId}
        mailboxes={props.mailboxes}
        timezone={props.timezone}
      />
    );
  }

  return null;
}
