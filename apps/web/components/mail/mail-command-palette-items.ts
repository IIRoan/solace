import { Inbox, type LucideIcon } from "lucide-react";
import { getBaseSettingsNavigationItems, getRootBaseSettingsNavigationItems } from "../command-palette/base-navigation";
import { MAIL_SETTINGS_NAV_ITEMS } from "./mail-settings-navigation";

export interface MailPaletteItem {
  id: string;
  label: string;
  icon: LucideIcon;
  description: string;
  keywords?: readonly string[];
}

const MAIL_SETTINGS_HUB_ITEM: MailPaletteItem = {
  id: "mail-settings",
  label: "Mail settings",
  icon: Inbox,
  description: "Mailboxes, labels, contacts, composing, display, list, shortcuts",
};

/** Mail's own pages, then the account-wide ones; the narrow menu folds Mail's pages under one row. */
export function buildMailPaletteSections(input: { timezone?: string; beside: boolean }) {
  const mailItems: MailPaletteItem[] = input.beside ? MAIL_SETTINGS_NAV_ITEMS : [MAIL_SETTINGS_HUB_ITEM];
  const generalItems: MailPaletteItem[] = getRootBaseSettingsNavigationItems({ timezone: input.timezone });
  return [
    { label: "Mail", items: mailItems },
    { label: "General", items: generalItems },
  ];
}

/** Every page the search field finds, including those the menu nests under others. */
export function buildMailPaletteSearchItems(input: { timezone?: string }): MailPaletteItem[] {
  return [...MAIL_SETTINGS_NAV_ITEMS, ...getBaseSettingsNavigationItems({ timezone: input.timezone })];
}
