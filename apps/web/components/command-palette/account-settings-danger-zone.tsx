"use client";

import { DeleteAccountDialog } from "@/components/settings/delete-account-dialog";
import { confirmActionToast } from "@/components/settings/settings-confirm-toast";
import {
  PaletteButton,
  PaletteSection,
  PaletteSettingRow,
} from "./palette-ui";

export function AccountDangerZone({
  isBusy,
  deletingAccount,
  handleReset,
  handleDeleteAccount,
}: {
  isBusy: boolean;
  deletingAccount: boolean;
  handleReset: () => void;
  handleDeleteAccount: (password: string) => Promise<void>;
}) {
  return (
    <PaletteSection label="Danger Zone">
      <PaletteSettingRow
        label="Reset to Defaults"
        description="Restore preferences to their original values."
      >
        <PaletteButton
          variant="secondary"
          disabled={isBusy}
          onClick={() =>
            confirmActionToast({
              id: "confirm-reset-settings",
              title: "Reset all settings?",
              description:
                "This will reset all settings to their default values. This cannot be undone.",
              confirmLabel: "Reset all settings",
              destructive: true,
              onConfirm: handleReset,
            })
          }
        >
          Reset
        </PaletteButton>
      </PaletteSettingRow>

      <PaletteSettingRow
        label="Delete Account"
        description="Permanently remove your account and all data."
      >
        <DeleteAccountDialog onConfirm={handleDeleteAccount}>
          <PaletteButton
            variant="destructive"
            loading={deletingAccount}
            disabled={isBusy}
          >
            Delete Account
          </PaletteButton>
        </DeleteAccountDialog>
      </PaletteSettingRow>
    </PaletteSection>
  );
}
