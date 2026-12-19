import React, { useMemo, useReducer, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { getErrorMessage, partitionCalendarsByKind } from "@workspace/calendar-core";
import {
  NATIONAL_HOLIDAY_CALENDARS,
  normalizeSubscriptionFeedUrl,
  SUBSCRIPTION_FEED_URL_HELP_TEXT,
} from "@workspace/calendar-ics";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import {
  useCalendarSubscriptions,
  useCalendars,
  useCreateSubscription,
  useImportIcs,
} from "../../hooks/use-calendar-management";
import { isNamedCalendarColor, resolveCalendarSwatchColor } from "../../lib/calendar-color-utils";
import {
  validateCreateSubscriptionInput,
  type SubscriptionFieldErrors,
} from "../../lib/subscription-utils";
import { ColorPicker } from "../event/ColorPicker";
import { useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetGroup,
  SheetGroupBlock,
  SheetMessage,
  SheetItem,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";

type HolidayCalendar = (typeof NATIONAL_HOLIDAY_CALENDARS)[number];

type PickedIcsFile = {
  name: string;
  content: string;
};

interface FeedForm {
  name: string;
  url: string;
  color: string;
  errors: SubscriptionFieldErrors;
}

type FeedFormAction =
  | { type: "edit"; field: "name" | "url"; value: string }
  | { type: "color"; color: string }
  | { type: "validated"; errors: SubscriptionFieldErrors };

const EMPTY_FEED_FORM: FeedForm = { name: "", url: "", color: "indigo", errors: {} };

function feedFormReducer(form: FeedForm, action: FeedFormAction): FeedForm {
  switch (action.type) {
    case "edit":
      return {
        ...form,
        [action.field]: action.value,
        errors: { ...form.errors, [action.field]: undefined },
      };
    case "color":
      return { ...form, color: action.color };
    case "validated":
      return { ...form, errors: action.errors };
  }
}

export function SubscriptionCreatePage() {
  const { theme } = useTheme();
  const { toast } = useToast();
  const { back } = useSheetPageNavigator();
  const { data: calendars = [] } = useCalendars();
  const { data: subscriptions = [] } = useCalendarSubscriptions();
  const createSubscription = useCreateSubscription();
  const importIcs = useImportIcs();

  const [feed, dispatchFeed] = useReducer(feedFormReducer, EMPTY_FEED_FORM);
  const [pickedFile, setPickedFile] = useState<PickedIcsFile | null>(null);
  const [importCalendarId, setImportCalendarId] = useState<string>();
  const [holidaySearch, setHolidaySearch] = useState("");

  const { ownedCalendars } = useMemo(() => partitionCalendarsByKind(calendars), [calendars]);
  const selectedImportCalendarId =
    importCalendarId ??
    (ownedCalendars.find((calendar) => calendar.isDefault) ?? ownedCalendars[0])?.id;

  const subscribedUrls = useMemo(
    () => new Set(subscriptions.map((subscription) => normalizeSubscriptionFeedUrl(subscription.url))),
    [subscriptions],
  );

  const holidays = useMemo(
    () => NATIONAL_HOLIDAY_CALENDARS.map((holiday) => ({
      ...holiday,
      normalizedUrl: normalizeSubscriptionFeedUrl(holiday.url),
    })),
    [],
  );
  const filteredHolidays = useMemo(() => {
    const search = holidaySearch.trim().toLowerCase();
    if (!search) return holidays;
    return holidays.filter((holiday) =>
      [holiday.label, holiday.countryName, holiday.language]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(search),
    );
  }, [holidaySearch, holidays]);

  const pendingSubscriptionUrl = createSubscription.isPending
    ? createSubscription.variables?.url
    : undefined;

  const handleAddFeed = () => {
    const errors = validateCreateSubscriptionInput({
      name: feed.name,
      url: feed.url,
      color: feed.color,
    });
    dispatchFeed({ type: "validated", errors });
    if (errors.name || errors.url || errors.color) return;

    createSubscription.mutate(
      { name: feed.name.trim(), url: normalizeSubscriptionFeedUrl(feed.url), color: feed.color.trim() },
      { onSuccess: back },
    );
  };

  const handlePickFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;

      const asset = result.assets[0];
      if (!asset || !asset.name.toLowerCase().endsWith(".ics")) {
        toast("Choose a .ics calendar file to import", "error");
        return;
      }
      const file = new File(asset.uri);
      // The picker's cache copy is plaintext, so it is deleted once read.
      const content = await file.text().finally(() => file.delete());
      setPickedFile({ name: asset.name, content });
    } catch (error) {
      toast(getErrorMessage(error, "Failed to read the selected file"), "error");
    }
  };

  const handleImport = () => {
    if (!pickedFile || !selectedImportCalendarId) return;
    importIcs.mutate(
      {
        calendarId: selectedImportCalendarId,
        icsContent: pickedFile.content,
        fileName: pickedFile.name,
      },
      { onSuccess: () => setPickedFile(null) },
    );
  };

  const handleAddHoliday = (holiday: HolidayCalendar) => {
    createSubscription.mutate({
      name: holiday.label,
      url: holiday.url,
      color: holiday.defaultColor,
    });
  };

  const feedError = feed.errors.name ?? feed.errors.url;

  return (
    <SheetScroll>
      <SheetSection title="Subscribe to a feed" footer={SUBSCRIPTION_FEED_URL_HELP_TEXT}>
        <SheetGroup>
          <SheetTextField
            key="name"
            value={feed.name}
            onChangeText={(value) => dispatchFeed({ type: "edit", field: "name", value })}
            placeholder="Name"
            accessibilityLabel="Feed name"
          />
          <SheetTextField
            key="url"
            value={feed.url}
            onChangeText={(value) => dispatchFeed({ type: "edit", field: "url", value })}
            placeholder="https://example.com/calendar.ics"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel="Feed URL"
          />
        </SheetGroup>
        {feedError ? <SheetMessage tone="destructive" text={feedError} /> : null}
      </SheetSection>

      <SheetSection title="Feed color">
        <SheetGroup>
          <SheetGroupBlock>
            <ColorPicker
              selectedColor={isNamedCalendarColor(feed.color) ? feed.color : undefined}
              onColorSelect={(color) => dispatchFeed({ type: "color", color })}
            />
          </SheetGroupBlock>
        </SheetGroup>
        {feed.errors.color ? <SheetMessage tone="destructive" text={feed.errors.color} /> : null}
      </SheetSection>

      <SheetButton
        label="Add feed"
        onPress={handleAddFeed}
        pending={pendingSubscriptionUrl === normalizeSubscriptionFeedUrl(feed.url)}
        disabled={createSubscription.isPending}
      />

      <SheetSection
        title="Import an .ics file"
        footer={
          ownedCalendars.length === 0
            ? "Create a calendar before importing events from a file."
            : "Events are copied once into the calendar you choose."
        }
      >
        <SheetGroup>
          <SheetItem
            label={pickedFile ? pickedFile.name : "Choose file"}
            detail={pickedFile ? "Tap to choose another file" : undefined}
            icon="file-text"
            chevron
            disabled={ownedCalendars.length === 0}
            onPress={() => void handlePickFile()}
          />
        </SheetGroup>
      </SheetSection>

      {pickedFile && ownedCalendars.length > 0 ? (
        <>
          <SheetSection title="Import into">
            <SheetGroup>
              {ownedCalendars.map((calendar) => {
                const selected = calendar.id === selectedImportCalendarId;
                return (
                  <SheetItem
                    key={calendar.id}
                    label={calendar.name}
                    detail={calendar.isDefault ? "Default" : undefined}
                    swatch={resolveCalendarSwatchColor(calendar.color, theme)}
                    checked={selected}
                    onPress={() => setImportCalendarId(calendar.id)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                  />
                );
              })}
            </SheetGroup>
          </SheetSection>
          <SheetButton label="Import events" onPress={handleImport} pending={importIcs.isPending} />
        </>
      ) : null}

      <SheetSection title="Holidays">
        <SheetGroup>
          <SheetTextField
            value={holidaySearch}
            onChangeText={setHolidaySearch}
            placeholder="Search country or language"
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Search holiday calendars"
          />
        </SheetGroup>
        {filteredHolidays.length === 0 ? (
          <SheetMessage text="No holiday calendars match your search." />
        ) : (
          <SheetGroup>
            {filteredHolidays.map((holiday) => {
              const added = subscribedUrls.has(holiday.normalizedUrl);
              return (
                <SheetItem
                  key={holiday.id}
                  label={holiday.label}
                  detail={
                    holiday.language
                      ? `${holiday.countryName} · ${holiday.language}`
                      : holiday.countryName
                  }
                  swatch={resolveCalendarSwatchColor(holiday.defaultColor, theme)}
                  accessory={added ? "check" : "plus"}
                  pending={pendingSubscriptionUrl === holiday.url}
                  onPress={added ? undefined : () => handleAddHoliday(holiday)}
                  accessibilityLabel={`Add ${holiday.label}`}
                />
              );
            })}
          </SheetGroup>
        )}
      </SheetSection>
    </SheetScroll>
  );
}
