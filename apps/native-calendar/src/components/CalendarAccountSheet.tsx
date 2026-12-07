import React from "react";
import {
  AccountSheet,
  type AccountSheetConfig,
} from "@workspace/native-core/components/AccountSheet";
import { SHARED_SETTINGS_SHEET_PAGES } from "@workspace/native-core/components/settings/sections";
import {
  accountSheetGroupDefs,
  buildAccountSheetGroups,
} from "@workspace/native-core/lib/account-sheet-model";
import { SETTINGS_HUB_ICONS } from "@workspace/native-core/lib/settings-nav-icons";
import { SHARED_SETTINGS_SEARCH_ENTRIES } from "@workspace/native-core/lib/settings-search-entries";
import { CALENDAR_SETTINGS_SEARCH_ENTRIES } from "../lib/settings-search-entries";
import { CalendarsSheetContent } from "./calendars/CalendarsSheet";
import { RiftboundSettingsContent } from "./settings/sections/RiftboundSettingsContent";
import { SpecialSettingsContent } from "./settings/sections/SpecialSettingsContent";
import { CalendarSettingsContent } from "./settings/sections/CalendarSettingsContent";
import { CalendarAppearanceSettingsContent } from "./settings/sections/CalendarAppearanceSettingsContent";
import {
  CALENDARS_ROOT_PAGE,
  isCalendarsSheetPage,
} from "../lib/calendars-sheet-pages";
import { LISTS_ROOT_PAGE, isListsSheetPage } from "../lib/lists-sheet";
import { useNativeListsEnabled } from "../hooks/use-lists";
import { ListsSheetContent } from "./lists/ListsSheetContent";

const LABELS: Readonly<Record<string, string | undefined>> = {
  [CALENDARS_ROOT_PAGE]: "Calendars",
  [LISTS_ROOT_PAGE]: "Lists",
  calendar: "Calendar settings",
  special: "Special",
  riftbound: "Riftbound",
};

function calendarGroups(ids: string[]) {
  return buildAccountSheetGroups(accountSheetGroupDefs({ title: "Calendar", ids }), LABELS);
}

const CALENDAR_ACCOUNT_SHEET_CONFIG: AccountSheetConfig = {
  groups: calendarGroups([CALENDARS_ROOT_PAGE, "calendar", "special"]),
  searchEntries: [
    ...SHARED_SETTINGS_SEARCH_ENTRIES,
    ...CALENDAR_SETTINGS_SEARCH_ENTRIES,
  ],
  pages: {
    ...SHARED_SETTINGS_SHEET_PAGES,
    appearance: CalendarAppearanceSettingsContent,
    calendar: CalendarSettingsContent,
    special: SpecialSettingsContent,
    riftbound: RiftboundSettingsContent,
  },
  icons: {
    ...SETTINGS_HUB_ICONS,
    [CALENDARS_ROOT_PAGE]: "calendar",
    [LISTS_ROOT_PAGE]: "list",
    calendar: "settings",
    special: "star",
    riftbound: "award",
  },
  labels: LABELS,
  customPages: {
    isPage: (pageId) => isCalendarsSheetPage(pageId) || isListsSheetPage(pageId),
    render: (pageId) =>
      isListsSheetPage(pageId) ? (
        <ListsSheetContent pageId={pageId} rootBackLabel="Back to settings" />
      ) : (
        <CalendarsSheetContent pageId={pageId} rootBackLabel="Back to settings" />
      ),
  },
};

/** Accounts granted Lists see it beside Calendars. */
const CALENDAR_ACCOUNT_SHEET_CONFIG_WITH_LISTS: AccountSheetConfig = {
  ...CALENDAR_ACCOUNT_SHEET_CONFIG,
  groups: calendarGroups([CALENDARS_ROOT_PAGE, LISTS_ROOT_PAGE, "calendar", "special"]),
};

export function CalendarAccountSheet({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) {
  const listsEnabled = useNativeListsEnabled();
  return (
    <AccountSheet
      visible={visible}
      config={listsEnabled ? CALENDAR_ACCOUNT_SHEET_CONFIG_WITH_LISTS : CALENDAR_ACCOUNT_SHEET_CONFIG}
      onDismiss={onDismiss}
    />
  );
}
