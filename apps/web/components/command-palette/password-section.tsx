"use client";

import { useId, useReducer } from "react";
import { toast } from "@workspace/ui/lib/toast";
import { getAccountSettingsErrorMessage } from "./account-settings-utils";
import {
  initialSecurityUiState,
  securityUiReducer,
} from "./account-settings-ui-state";
import {
  PaletteButton,
  PaletteField,
  PaletteFormActions,
  PaletteSettingRow,
} from "./palette-ui";
import { PALETTE_INPUT_CLASS } from "./palette-styles";

interface PasswordSectionProps {
  hasPasswordAccount: boolean;
  changingPassword: boolean;
  handleChangePassword: (v: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
}

export function PasswordSection({
  hasPasswordAccount,
  changingPassword,
  handleChangePassword,
}: PasswordSectionProps) {
  const fieldId = useId();
  const [security, dispatch] = useReducer(
    securityUiReducer,
    initialSecurityUiState,
  );
  const {
    activeForm,
    currentPassword: currentPwd,
    newPassword: newPwd,
    confirmPassword: confirmPwd,
  } = security;

  const isBusy = changingPassword;
  const isFormOpen = activeForm !== null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPwd.trim()) {
      toast.error("Enter a new password.");
      return;
    }
    if (!currentPwd.trim()) {
      toast.error("Enter your current password.");
      return;
    }
    if (newPwd !== confirmPwd) {
      toast.error("New password and confirmation must match.");
      return;
    }
    try {
      await handleChangePassword({
        currentPassword: currentPwd,
        newPassword: newPwd,
      });
      toast.success("Password updated. You're signed out everywhere else.");
      dispatch({ type: "finishForm" });
    } catch (err) {
      toast.error(getAccountSettingsErrorMessage(err));
    }
  };

  if (!hasPasswordAccount) return null;

  const newLabel = "New password";
  const confirmLabel = "Confirm new password";

  return (
    <div>
      {!isFormOpen ? (
        <PaletteSettingRow
          label="Password"
          description="Also unlocks your encryption on a new device"
        >
          <PaletteButton
            variant="secondary"
            aria-label="Change Password"
            onClick={() => dispatch({ type: "openForm", form: "change-password" })}
            disabled={isBusy}
          >
            Change
          </PaletteButton>
        </PaletteSettingRow>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)}>
          <PaletteField label="Current password" htmlFor={`${fieldId}-current`}>
            <input
              id={`${fieldId}-current`}
              aria-label="Current password"
              type="password"
              value={currentPwd}
              onChange={(e) =>
                dispatch({
                  type: "setField",
                  field: "currentPassword",
                  value: e.target.value,
                })
              }
              autoComplete="current-password"
              disabled={isBusy}
              className={PALETTE_INPUT_CLASS}
            />
          </PaletteField>
          <PaletteField label={newLabel} htmlFor={`${fieldId}-new`}>
            <input
              id={`${fieldId}-new`}
              aria-label={newLabel}
              type="password"
              value={newPwd}
              onChange={(e) =>
                dispatch({
                  type: "setField",
                  field: "newPassword",
                  value: e.target.value,
                })
              }
              autoComplete="new-password"
              disabled={isBusy}
              className={PALETTE_INPUT_CLASS}
            />
          </PaletteField>
          <PaletteField label={confirmLabel} htmlFor={`${fieldId}-confirm`}>
            <input
              id={`${fieldId}-confirm`}
              aria-label={confirmLabel}
              type="password"
              value={confirmPwd}
              onChange={(e) =>
                dispatch({
                  type: "setField",
                  field: "confirmPassword",
                  value: e.target.value,
                })
              }
              autoComplete="new-password"
              disabled={isBusy}
              className={PALETTE_INPUT_CLASS}
            />
          </PaletteField>
          <PaletteFormActions>
            <PaletteButton
              variant="ghost"
              onClick={() => dispatch({ type: "cancelForm" })}
              disabled={isBusy}
            >
              Cancel
            </PaletteButton>
            <PaletteButton type="submit" variant="primary" loading={isBusy}>
              Update Password
            </PaletteButton>
          </PaletteFormActions>
        </form>
      )}
    </div>
  );
}
