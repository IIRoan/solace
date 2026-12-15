import { Bell, Globe, Palette, Shield, User, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type BasePaletteView =
  | "appearance"
  | "time-region"
  | "notifications"
  | "account"
  | "security"
  | "invites";

export interface BasePaletteNavigationItem {
  id: BasePaletteView;
  label: string;
  icon: LucideIcon;
  description: string;
  targetView: BasePaletteView;
  keywords: string[];
  parent: BasePaletteView | null;
}

export const BASE_SETTINGS_NAVIGATION_ITEMS: BasePaletteNavigationItem[] = [
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    description: "Theme and layout settings",
    targetView: "appearance",
    keywords: [
      "theme",
      "dark mode",
      "light mode",
      "appearance",
      "compact",
      "view",
    ],
    parent: null,
  },
  {
    id: "time-region",
    label: "Time & Region",
    icon: Globe,
    description: "Timezone and format preferences",
    targetView: "time-region",
    keywords: ["timezone", "time zone", "time format", "region", "12 hour", "24 hour", "am pm"],
    parent: null,
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    description: "Email reminders and iPhone alerts",
    targetView: "notifications",
    keywords: [
      "notification",
      "email",
      "reminder",
      "alert",
      "push",
      "iphone",
      "lock screen",
      "device",
    ],
    parent: null,
  },
  {
    id: "account",
    label: "Account",
    icon: User,
    description: "Manage your account and preferences",
    targetView: "account",
    keywords: ["account", "reset", "settings", "delete account"],
    parent: null,
  },
  {
    id: "security",
    label: "Security",
    icon: Shield,
    description: "Security settings",
    targetView: "security",
    keywords: ["security", "passkey", "authentication", "password", "recovery kit", "forgot password"],
    parent: "account",
  },
  {
    id: "invites",
    label: "Invites",
    icon: Users,
    description: "Invite friends to join Solace",
    targetView: "invites",
    keywords: ["invite", "invitations", "friends", "share", "referral"],
    parent: "account",
  },
];

export function getBaseSettingsNavigationItems(input: { timezone?: string } = {}) {
  return BASE_SETTINGS_NAVIGATION_ITEMS.map((item) => ({
    ...item,
    description:
      item.id === "time-region" && input.timezone
        ? input.timezone
        : item.description,
  }));
}

export function getRootBaseSettingsNavigationItems(input: {
  timezone?: string;
} = {}) {
  return getBaseSettingsNavigationItems(input).filter((item) => item.parent === null);
}
