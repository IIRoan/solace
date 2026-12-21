"use client";

import { normalizeSubscriptionFeedUrl } from "@workspace/calendar-ics";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Badge } from "@workspace/ui/components/ui/badge";
import { Button } from "@workspace/ui/components/ui/button";
import { useState } from "react";

import {
  PaletteEmptyState,
  PaletteSearchField,
} from "@/components/command-palette/palette-ui";
import { SubscriptionView } from "./subscription-presentation";
import type { SubscriptionViewProps } from "./subscription-shared";
import {
  filterHolidayCalendars,
  type HolidayCalendar,
} from "./subscription-shared";

export function HolidayCalendarsView({
  subscriptions,
  onBack: goBackToMain,
  onDelete: handleDeleteSubscription,
  loading,
  createMutation,
  queryError,
  onRetry,
}: SubscriptionViewProps) {
  const [holidaySearch, setHolidaySearch] = useState("");
  const normalizeSubscriptionUrl = normalizeSubscriptionFeedUrl;
  const subscriptionByNormalizedUrl = new Map(
    subscriptions.map((subscription) => [
      normalizeSubscriptionUrl(subscription.url),
      subscription,
    ]),
  );
  const filteredHolidayCalendars = filterHolidayCalendars(holidaySearch);
  const handleCreateHolidayCalendar = (holidayCalendar: HolidayCalendar) =>
    createMutation.mutate({
      name: holidayCalendar.label,
      url: holidayCalendar.url,
      color: holidayCalendar.defaultColor,
    });
  return (
    <SubscriptionView
      queryError={queryError}
      onRetry={onRetry}
      title="Holiday Calendars"
      backLabel="Subscriptions"
      onBack={goBackToMain}
      toolbar={
        <PaletteSearchField
          value={holidaySearch}
          onChange={setHolidaySearch}
          label="Search holiday calendars"
          placeholder="Search country or language…"
        />
      }
    >
      {filteredHolidayCalendars.length === 0 ? (
        <PaletteEmptyState>No calendars match your search.</PaletteEmptyState>
      ) : (
        filteredHolidayCalendars.map((hc) => {
          const normalizedUrl = normalizeSubscriptionUrl(hc.url);
          const existingSub = subscriptionByNormalizedUrl.get(normalizedUrl);
          return (
            <div
              key={hc.id}
              className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted md:min-h-9"
            >
              <span className="flex size-5 shrink-0 items-center justify-center">
                <span
                  className="size-3 rounded-full"
                  style={{
                    backgroundColor: getColorSwatchValue(
                      existingSub?.calendar.color ?? hc.defaultColor,
                    ),
                  }}
                />
              </span>
              <span className="text-[15px] leading-[130%] flex-1 truncate">
                {hc.label}
              </span>
              {existingSub ? (
                <div className="flex items-center gap-2 shrink-0">
                  <Badge
                    variant="secondary"
                    className="text-[11px] bg-accent/10 text-accent px-1.5 py-0 h-auto"
                  >
                    Added
                  </Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    disabled={loading}
                    onClick={() => handleDeleteSubscription(existingSub)}
                    className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                  >
                    Remove
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={loading}
                  onClick={() => handleCreateHolidayCalendar(hc)}
                  className="h-7 px-2 text-xs shrink-0"
                >
                  Add
                </Button>
              )}
            </div>
          );
        })
      )}
    </SubscriptionView>
  );
}
