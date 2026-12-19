import type { SectionMessage } from "./account-settings-types";

export type SecurityForm = "change-password" | null;

export type SecurityUiState = {
  activeForm: SecurityForm;
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  message: SectionMessage;
};

export type SecurityUiAction =
  | { type: "openForm"; form: NonNullable<SecurityForm> }
  | { type: "cancelForm" }
  | { type: "finishForm" }
  | {
      type: "setField";
      field: "currentPassword" | "newPassword" | "confirmPassword";
      value: string;
    }
  | { type: "setMessage"; message: SectionMessage }
  | { type: "resetFields" };

export const initialSecurityUiState: SecurityUiState = {
  activeForm: null,
  currentPassword: "",
  newPassword: "",
  confirmPassword: "",
  message: null,
};

export function securityUiReducer(
  state: SecurityUiState,
  action: SecurityUiAction,
): SecurityUiState {
  switch (action.type) {
    case "openForm":
      return {
        ...state,
        activeForm: action.form,
        message: null,
      };
    case "cancelForm":
      return {
        ...state,
        activeForm: null,
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
        message: null,
      };
    case "finishForm":
      return {
        ...state,
        activeForm: null,
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      };
    case "setField":
      return { ...state, [action.field]: action.value };
    case "setMessage":
      return { ...state, message: action.message };
    case "resetFields":
      return {
        ...state,
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      };
    default:
      return state;
  }
}

export type ProfileUiState = {
  showAvatarForm: boolean;
  message: SectionMessage;
};

export type ProfileUiAction =
  | { type: "toggleAvatarForm" }
  | { type: "closeAvatarForm" }
  | { type: "setMessage"; message: SectionMessage };

export const initialProfileUiState: ProfileUiState = {
  showAvatarForm: false,
  message: null,
};

export function profileUiReducer(
  state: ProfileUiState,
  action: ProfileUiAction,
): ProfileUiState {
  switch (action.type) {
    case "toggleAvatarForm":
      return {
        ...state,
        showAvatarForm: !state.showAvatarForm,
        message: null,
      };
    case "closeAvatarForm":
      return { ...state, showAvatarForm: false, message: null };
    case "setMessage":
      return { ...state, message: action.message };
    default:
      return state;
  }
}
