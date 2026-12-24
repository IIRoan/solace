export type MailPaletteView =
  | "main"
  | "general"
  | "privacy"
  | "account"
  | "appearance"
  | "time-region"
  | "timezone"
  | "notifications"
  | "security"
  | "passkeys"
  | "mailboxes"
  | "mailbox-create"
  | "mailbox-edit"
  | "invites"
  | "labels"
  | "label-create"
  | "label-edit"
  | "mail-writing"
  | "mail-reading"
  | "composing"
  | "templates"
  | "signatures"
  | "mail-display"
  | "trusted-senders"
  | "mail-list"
  | "contacts"
  | "mail-senders"
  | "mail-rules"
  | "auto-reply"
  | "masked-addresses"
  | "scheduled"
  | "mail-settings"
  | "lists"
  | "lists-sharing";

export type MailPaletteChromeState = {
  navHistory: MailPaletteView[];
  passkeyAddMode: boolean;
};

export type MailPaletteChromeAction =
  | { type: "reset"; view: MailPaletteView }
  | { type: "goForward"; view: MailPaletteView; passkeyAddMode?: boolean }
  | { type: "goBack" }
  | { type: "showMain" }
  | { type: "setPasskeyAddMode"; enabled: boolean };

export function createInitialMailChromeState(
  view: MailPaletteView = "main",
): MailPaletteChromeState {
  return { navHistory: view === "main" ? ["main"] : ["main", view], passkeyAddMode: false };
}

export function mailPaletteChromeReducer(
  state: MailPaletteChromeState,
  action: MailPaletteChromeAction,
): MailPaletteChromeState {
  switch (action.type) {
    case "reset":
      return createInitialMailChromeState(action.view);
    case "goForward":
      return {
        ...state,
        passkeyAddMode: action.passkeyAddMode ?? state.passkeyAddMode,
        navHistory: [...state.navHistory, action.view],
      };
    case "goBack":
      return {
        ...state,
        passkeyAddMode: false,
        navHistory:
          state.navHistory.length > 1 ? state.navHistory.slice(0, -1) : ["main"],
      };
    case "showMain":
      return { ...state, navHistory: ["main"] };
    case "setPasskeyAddMode":
      return { ...state, passkeyAddMode: action.enabled };
    default:
      return state;
  }
}
