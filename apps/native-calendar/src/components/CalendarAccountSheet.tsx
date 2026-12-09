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

const LABELS: Readonly<Record<string, string | undefined>> = {
  [CALENDARS_ROOT_PAGE]: "Calendars",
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
    calendar: "settings",
    special: "star",
    riftbound: "award",
  },
  labels: LABELS,
  customPages: {
    isPage: isCalendarsSheetPage,
    render: (pageId) => <CalendarsSheetContent pageId={pageId} rootBackLabel="Back to settings" />,
  },
};

export function CalendarAccountSheet({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) {
  return (
    <AccountSheet
      visible={visible}
      config={CALENDAR_ACCOUNT_SHEET_CONFIG}
      onDismiss={onDismiss}
    />
  );
}
