"use client";

import type { ReactNode } from "react";
import {
  EVENT_ENCRYPTION_HINT,
  MAIL_ENCRYPTION_HINT,
} from "@workspace/calendar-core";
import { usePasskeys } from "@/hooks/use-passkeys";
import { usePrivateSearchIndexControls } from "@/hooks/use-private-search-index-controls";
import { PasswordSection } from "@/components/command-palette/password-section";
import { RecoveryKitSettings } from "@/components/command-palette/recovery-kit-settings";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import {
  PaletteButton,
  PaletteNavRow,
  PaletteSection,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { confirmDeleteAccountToast } from "./settings-confirm-toast";

export function PrivacySecuritySettings({
  open = true,
  goBack,
  onOpenPasskeys,
  hasPasswordAccount = false,
  changingPassword = false,
  handleChangePassword,
  deletingAccount = false,
  accountEmail = null,
  handleDeleteAccount,
  privateSearchIndexOverride,
  olderKeys,
}: {
  open?: boolean;
  goBack: () => void;
  onOpenPasskeys: () => void;
  hasPasswordAccount?: boolean;
  changingPassword?: boolean;
  handleChangePassword?: (values: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
  deletingAccount?: boolean;
  accountEmail?: string | null;
  handleDeleteAccount?: () => void;
  privateSearchIndexOverride?: {
    enabled: boolean;
    enable: () => void;
    disable: () => void;
  };
  /** Mail alone can check this, because Calendar never opens the mail keys. */
  olderKeys?: ReactNode;
}) {
  const defaultSearchIndex = usePrivateSearchIndexControls();
  const privateSearchIndex = privateSearchIndexOverride ?? defaultSearchIndex;
  const { data: passkeys = [], isLoading: passkeysLoading } = usePasskeys(open);

  const passkeyCountLabel = passkeysLoading
    ? undefined
    : passkeys.length === 0
      ? "None"
      : passkeys.length === 1
        ? "1 passkey"
        : `${passkeys.length} passkeys`;

  return (
    <PaletteView
      title="Privacy and security"
      subtitle="Your events, settings and mail are encrypted on your devices. These are the keys that open them."
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label="Signing in">
        <PaletteNavRow
          label="Passkeys"
          description="Face ID, Touch ID or a security key"
          value={passkeyCountLabel}
          onClick={onOpenPasskeys}
        />
        {hasPasswordAccount && handleChangePassword ? (
          <PasswordSection
            hasPasswordAccount={hasPasswordAccount}
            changingPassword={changingPassword}
            handleChangePassword={handleChangePassword}
          />
        ) : null}
      </PaletteSection>

      {hasPasswordAccount ? (
        <PaletteSection label="If you lose access">
          <RecoveryKitSettings />
        </PaletteSection>
      ) : null}

      <PaletteSection label="Encryption">
        <PaletteSettingRow
          label="Event encryption"
          description={EVENT_ENCRYPTION_HINT}
        />
        <PaletteSettingRow
          label="Mail encryption"
          description={MAIL_ENCRYPTION_HINT}
        />
        <SettingToggleRow
          label="Search mail text on this device"
          description="An encrypted index of your newest 1,000 messages"
          checked={privateSearchIndex.enabled}
          onToggle={
            privateSearchIndex.enabled
              ? privateSearchIndex.disable
              : privateSearchIndex.enable
          }
        />
        {olderKeys}
      </PaletteSection>

      {handleDeleteAccount ? (
        <PaletteSection label="Account">
          <PaletteSettingRow
            label="Delete account"
            description="Permanently remove your account, calendars, mail, and settings."
          >
            <PaletteButton
              variant="destructive"
              loading={deletingAccount}
              disabled={deletingAccount || changingPassword}
              onClick={() =>
                confirmDeleteAccountToast({
                  accountEmail,
                  onConfirm: handleDeleteAccount,
                })
              }
            >
              Delete account
            </PaletteButton>
          </PaletteSettingRow>
        </PaletteSection>
      ) : null}
    </PaletteView>
  );
}
