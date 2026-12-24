import type { PaletteView } from "./constants";

const PARENT_CHAINS: Partial<Record<PaletteView, PaletteView[]>> = {
  general: ["main"],
  appearance: ["main"],
  "time-region": ["main"],
  timezone: ["main", "general"],
  notifications: ["main"],
  privacy: ["main"],
  calendar: ["main"],
  "calendar-defaults": ["main"],
  special: ["main"],
  riftbound: ["main", "calendar"],
  account: ["main"],
  security: ["main"],
  passkeys: ["main", "privacy"],
  calendars: ["main"],
  "calendar-create": ["main", "calendars"],
  "calendar-edit": ["main", "calendars"],
  categories: ["main"],
  "category-create": ["main", "categories"],
  "category-edit": ["main", "categories"],
  trash: ["main"],
  subscriptions: ["main", "calendars"],
  "subscriptions-add-feed": ["main", "calendars", "subscriptions"],
  "subscriptions-holidays": ["main", "calendars", "subscriptions"],
  "subscriptions-import-ics": ["main", "calendars", "subscriptions"],
  "subscriptions-edit": ["main", "calendars", "subscriptions"],
  "event-editor": ["main"],
  invites: ["main", "general"],
  "mail-writing": ["main"],
  "mail-signatures": ["main", "mail-writing"],
  "mail-templates": ["main", "mail-writing"],
  "mail-reading": ["main"],
  "mail-trusted-senders": ["main", "mail-reading"],
  "mail-senders": ["main"],
  "mail-rules": ["main"],
  "mail-auto-reply": ["main"],
  "mail-masked-addresses": ["main"],
  lists: ["main"],
  "lists-sharing": ["main"],
};

export function buildInitialHistory(view: PaletteView): PaletteView[] {
  if (view === "main") return ["main"];
  const parents = PARENT_CHAINS[view];
  return parents ? [...parents, view] : ["main", view];
}

export function getDialogTitle(currentView: PaletteView): string {
  switch (currentView) {
    case "main":
      return "Settings";
    case "general":
      return "General";
    case "appearance":
      return "Appearance Settings";
    case "notifications":
      return "Notifications";
    case "privacy":
    case "security":
      return "Privacy and security";
    case "time-region":
      return "Time & Region Settings";
    case "timezone":
      return "Time zone";
    case "calendar":
    case "calendar-defaults":
      return "Calendar";
    case "mail-writing":
      return "Writing";
    case "mail-signatures":
      return "Signatures";
    case "mail-templates":
      return "Templates";
    case "mail-reading":
      return "Reading";
    case "mail-trusted-senders":
      return "Trusted senders";
    case "mail-senders":
      return "Blocked and allowed";
    case "mail-rules":
      return "Rules";
    case "mail-auto-reply":
      return "Auto-reply";
    case "mail-masked-addresses":
      return "Masked addresses";
    case "lists":
      return "Lists";
    case "lists-sharing":
      return "Sharing";
    case "special":
      return "Special";
    case "riftbound":
      return "Riftbound";
    case "account":
      return "Account Settings";
    case "security":
      return "Security";
    case "passkeys":
      return "Passkeys";
    case "invites":
      return "Invites";
    case "calendars":
      return "Calendar Management";
    case "calendar-create":
      return "Create Calendar";
    case "calendar-edit":
      return "Edit Calendar";
    case "categories":
      return "Categories";
    case "category-create":
      return "Create Category";
    case "category-edit":
      return "Edit Category";
    case "trash":
      return "Trash";
    case "subscriptions":
      return "Calendar Subscriptions";
    case "subscriptions-add-feed":
      return "Add External Feed";
    case "subscriptions-holidays":
      return "Holiday Calendars";
    case "subscriptions-import-ics":
      return "Import .ics File";
    case "subscriptions-edit":
      return "Edit Calendar";
    default:
      return "Settings";
  }
}
