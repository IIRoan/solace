"use client";

import { RotateCcw, Trash2 } from "lucide-react";
import {
  confirmActionToast,
  confirmDeleteAccountToast,
} from "@/components/settings/settings-confirm-toast";
import {
  PaletteButton,
  PaletteSection,
  PaletteSettingRow,
} from "./palette-ui";

export function AccountDangerZone({
  isBusy,
  deletingAccount,
  accountEmail,
  handleReset,
  handleDeleteAccount,
}: {
  isBusy: boolean;
  deletingAccount: boolean;
  accountEmail: string | null;
  handleReset: () => void;
  handleDeleteAccount: () => void;
}) {
  return (
    <PaletteSection label="Danger Zone">
      <PaletteSettingRow
        icon={RotateCcw}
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
        icon={Trash2}
        label="Delete Account"
        description="Permanently remove your account and all data."
      >
        <PaletteButton
          variant="destructive"
          loading={deletingAccount}
          disabled={isBusy}
          onClick={() =>
            confirmDeleteAccountToast({
              accountEmail,
              onConfirm: handleDeleteAccount,
            })
          }
        >
          Delete Account
        </PaletteButton>
      </PaletteSettingRow>
    </PaletteSection>
  );
}
