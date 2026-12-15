import type { Dispatch } from "react";
import { toast } from "@workspace/ui/lib/toast";

import { getAccountSettingsErrorMessage } from "./account-settings-utils";
import type { SecurityUiAction, SecurityUiState } from "./account-settings-ui-state";

export async function submitAccountSecurityPassword({
  security,
  dispatch,
  handleChangePassword,
}: {
  security: SecurityUiState;
  dispatch: Dispatch<SecurityUiAction>;
  handleChangePassword: (values: {
    currentPassword: string;
    newPassword: string;
  }) => Promise<void>;
}) {
  if (!security.newPassword.trim() || !security.currentPassword.trim()) {
    toast.error("Enter your current password and a new password.");
    return;
  }
  if (security.newPassword !== security.confirmPassword) {
    toast.error("New password and confirmation must match.");
    return;
  }

  try {
    await handleChangePassword({
      currentPassword: security.currentPassword,
      newPassword: security.newPassword,
    });
    toast.success(
      "Your password has been updated. It also unlocks your encrypted data when you sign in.",
    );
    dispatch({ type: "finishForm" });
  } catch (error) {
    toast.error(getAccountSettingsErrorMessage(error));
  }
}
