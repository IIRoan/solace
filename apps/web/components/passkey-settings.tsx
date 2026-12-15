"use client";

import React, { useState } from "react";
import { Loader2, Plus, Key, Smartphone, Usb } from "lucide-react";
import {
  useAddPasskey,
  useDeletePasskey,
  usePasskeys,
} from "@/hooks/use-passkeys";
import {
  PaletteButton,
  PaletteEmptyState,
  PaletteField,
  PaletteFormActions,
  PaletteSection,
  PaletteSectionLabel,
  PaletteSettingRow,
  PaletteView,
} from "./command-palette/palette-ui";
import { PALETTE_INPUT_CLASS } from "./command-palette/palette-styles";
import { confirmActionToast } from "./settings/settings-confirm-toast";

interface PasskeySettingsProps {
  open: boolean;
  onBack: () => void;
  startInAddMode?: boolean;
}

/** Better Auth passkey rows; the loader hook only guarantees a non-empty id. */
type PasskeyRow = {
  id: string;
  name?: string | null;
  deviceType?: string | null;
  createdAt?: string | Date | null;
};

export function PasskeySettings({
  open,
  onBack,
  startInAddMode = false,
}: PasskeySettingsProps) {
  const [showAddOverride, setShowAddPasskey] = useState<boolean | null>(null);
  const showAddPasskey = showAddOverride ?? startInAddMode;
  const [passkeyName, setPasskeyName] = useState("");
  const [nameError, setNameError] = useState<string>();

  const getDeviceIcon = (deviceType?: string | null) => {
    switch (deviceType) {
      case "platform":
        return Smartphone;
      case "cross-platform":
        return Usb;
      default:
        return Key;
    }
  };

  const { data: passkeys = [], isLoading: passkeyLoading } = usePasskeys(open);

  const addPasskeyMutation = useAddPasskey({
    onAdded: () => {
      setShowAddPasskey(false);
      setPasskeyName("");
    },
  });

  const deletePasskeyMutation = useDeletePasskey();

  const addPasskey = () => {
    if (!passkeyName.trim()) {
      setNameError("Enter a name for this passkey, such as the device it is on");
      return;
    }
    addPasskeyMutation.mutate(passkeyName);
  };

  return (
    <PaletteView
      title="Passkeys"
      subtitle="Sign in without typing your password. Solace still asks for a passkey before changing your password or recovery kit."
      backLabel="Privacy and security"
      onBack={onBack}
    >
      {!showAddPasskey ? (
        <>
          {passkeyLoading && passkeys.length === 0 ? (
            <PaletteEmptyState>
              <Loader2 className="mx-auto mb-2 size-5 animate-spin" />
              Loading passkeys…
            </PaletteEmptyState>
          ) : passkeys.length === 0 ? (
            <PaletteEmptyState>
              <span className="block text-[14px] font-medium text-foreground">
                No passkeys yet
              </span>
              <span className="block">
                Add a passkey for passwordless sign-in and security checks
              </span>
            </PaletteEmptyState>
          ) : (
            <PaletteSection label="Your passkeys">
              {passkeys.flatMap((passkey: PasskeyRow) => {
                if (!passkey?.id) return [];

                const DeviceIcon = getDeviceIcon(passkey?.deviceType);
                const passkeyLabel = passkey?.name || "Unnamed Passkey";
                return [
                  <PaletteSettingRow
                    key={passkey.id}
                    icon={DeviceIcon}
                    boxedIcon
                    label={passkeyLabel}
                    description={
                      passkey?.createdAt
                        ? `Added ${new Date(passkey.createdAt).toLocaleDateString(
                            undefined,
                            { dateStyle: "medium" },
                          )}`
                        : "Passkey"
                    }
                  >
                    <PaletteButton
                      variant="destructive"
                      aria-label={`Delete ${passkeyLabel}`}
                      onClick={() =>
                        confirmActionToast({
                          id: `confirm-delete-passkey-${passkey.id}`,
                          title: `Delete “${passkeyLabel}”?`,
                          description:
                            "You can no longer sign in with this passkey.",
                          confirmLabel: "Delete passkey",
                          destructive: true,
                          onConfirm: () =>
                            deletePasskeyMutation.mutate(passkey.id),
                        })
                      }
                    >
                      Remove
                    </PaletteButton>
                  </PaletteSettingRow>,
                ];
              })}
            </PaletteSection>
          )}

          <div className="mt-6">
            <PaletteButton
              variant="primary"
              onClick={() => setShowAddPasskey(true)}
              disabled={passkeyLoading}
              className="max-md:h-11 max-md:w-full max-md:rounded-[12px] max-md:text-[15px]"
            >
              <Plus className="size-4" />
              Add a passkey
            </PaletteButton>
          </div>
        </>
      ) : (
        <div className="mt-5">
          <PaletteSectionLabel>Add a passkey</PaletteSectionLabel>
          <PaletteField label="Passkey name" htmlFor="passkey-name">
            <input
              id="passkey-name"
              aria-label="Passkey Name"
              type="text"
              value={passkeyName}
              onChange={(e) => {
                setPasskeyName(e.target.value);
                setNameError(undefined);
              }}
              placeholder="e.g., iPhone Face ID, YubiKey"
              aria-invalid={nameError ? true : undefined}
              className={PALETTE_INPUT_CLASS}
            />
            {nameError ? (
              <p role="alert" className="text-[13px] text-destructive">
                {nameError}
              </p>
            ) : null}
          </PaletteField>
          <PaletteFormActions>
            <PaletteButton
              variant="ghost"
              onClick={() => {
                setShowAddPasskey(false);
                setPasskeyName("");
                setNameError(undefined);
              }}
              disabled={addPasskeyMutation.isPending}
            >
              Cancel
            </PaletteButton>
            <PaletteButton
              variant="primary"
              onClick={addPasskey}
              loading={addPasskeyMutation.isPending}
            >
              {addPasskeyMutation.isPending ? "Adding…" : "Create passkey"}
            </PaletteButton>
          </PaletteFormActions>
        </div>
      )}
    </PaletteView>
  );
}
