"use client";

import type { CalendarSubscription } from "@workspace/calendar-core";
import {
  getColorSwatchValue,
  useCalendarContext,
} from "@workspace/ui/components/calendar";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import {
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
} from "lucide-react";
import type { PaletteView } from "@/components/command-palette/constants";

import {
  PaletteEmptyState,
  PaletteNavRow,
  PaletteSection,
} from "@/components/command-palette/palette-ui";
import {
  SubscriptionStatusBadge,
  SubscriptionView,
} from "./subscription-presentation";
import type { SubscriptionViewProps } from "./subscription-shared";

export function SubscriptionListView({
  subscriptions,
  onBack: goBackToMain,
  onEdit: handleOpenEdit,
  onNavigateTo: goToSubView,
  isLoadingSubscriptions,
  syncMutation,
  queryError,
  onRetry,
}: SubscriptionViewProps & {
  onEdit: (subscription: CalendarSubscription) => void;
  onNavigateTo: (view: PaletteView) => void;
  isLoadingSubscriptions: boolean;
}) {
  const { toggleCalendarVisibility, isCalendarVisible } = useCalendarContext();
  const publicHolidaySubscriptions = subscriptions.filter(
    (subscription) => subscription.calendar.kind === "public_holiday",
  );
  const readOnlyCalendars = subscriptions
    .map((subscription) => ({ subscription }))
    .sort((left, right) => {
      if (left.subscription.calendar.kind !== right.subscription.calendar.kind)
        return left.subscription.calendar.kind === "public_holiday" ? -1 : 1;
      return left.subscription.calendar.name.localeCompare(
        right.subscription.calendar.name,
      );
    });
  const handleSyncSubscription = (subscription: CalendarSubscription) =>
    syncMutation.mutate(subscription.id);
  return (
    <SubscriptionView
      queryError={queryError}
      onRetry={onRetry}
      title="Subscriptions"
      onBack={goBackToMain}
    >
      <PaletteSection label="Actions">
        <PaletteNavRow
          icon={Plus}
          label="Add External Feed"
          onClick={() => goToSubView("subscriptions-add-feed")}
        />
        <PaletteNavRow
          icon={Globe}
          label="Browse Holiday Calendars"
          description={
            publicHolidaySubscriptions.length > 0
              ? `${publicHolidaySubscriptions.length} added`
              : undefined
          }
          onClick={() => goToSubView("subscriptions-holidays")}
        />
        <PaletteNavRow
          icon={FileText}
          label="Import .ics File"
          onClick={() => goToSubView("subscriptions-import-ics")}
        />
      </PaletteSection>

      <PaletteSection
        label={
          readOnlyCalendars.length > 0
            ? `Synced Calendars · ${readOnlyCalendars.length}`
            : "Synced Calendars"
        }
      >
        {isLoadingSubscriptions ? (
          <PaletteEmptyState>
            <Loader2 className="size-4 animate-spin" />
            Loading…
          </PaletteEmptyState>
        ) : readOnlyCalendars.length === 0 ? (
          <PaletteEmptyState>No synced calendars yet.</PaletteEmptyState>
        ) : (
          <>
            {readOnlyCalendars.map(({ subscription }) => {
              const isHoliday = subscription.calendar.kind === "public_holiday";
              return (
                <div
                  key={subscription.id}
                  className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted md:min-h-9"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    <span
                      className="size-3 rounded-full"
                      style={{
                        backgroundColor: getColorSwatchValue(
                          subscription.calendar.color,
                        ),
                      }}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(subscription)}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="text-[15px] leading-[130%] truncate">
                      {subscription.calendar.name}
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                      {isHoliday ? (
                        <Globe className="size-3 text-muted-foreground/50 shrink-0" />
                      ) : (
                        <Link2 className="size-3 text-muted-foreground/50 shrink-0" />
                      )}
                      <span className="text-xs text-muted-foreground">
                        {isHoliday ? "Holiday" : "External feed"}
                      </span>
                      {!isHoliday && (
                        <SubscriptionStatusBadge
                          status={subscription.lastSyncStatus}
                          lastErrorMessage={subscription.lastErrorMessage}
                        />
                      )}
                      {!isCalendarVisible(subscription.calendar.id) && (
                        <span className="text-xs text-muted-foreground">
                          · Hidden
                        </span>
                      )}
                    </div>
                  </button>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <SimpleTooltip
                      content={
                        isCalendarVisible(subscription.calendar.id)
                          ? "Hide calendar"
                          : "Show calendar"
                      }
                    >
                      <button
                        type="button"
                        onClick={() =>
                          toggleCalendarVisibility(subscription.calendar.id)
                        }
                        aria-label={
                          isCalendarVisible(subscription.calendar.id)
                            ? "Hide calendar"
                            : "Show calendar"
                        }
                        className="flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8"
                      >
                        {isCalendarVisible(subscription.calendar.id) ? (
                          <Eye className="size-3.5" />
                        ) : (
                          <EyeOff className="size-3.5" />
                        )}
                      </button>
                    </SimpleTooltip>
                    {!isHoliday && (
                      <SimpleTooltip content="Sync now">
                        <button
                          type="button"
                          onClick={() => handleSyncSubscription(subscription)}
                          disabled={syncMutation.isPending}
                          aria-label="Sync now"
                          className="flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8"
                        >
                          <RefreshCw
                            className={`size-3.5 ${syncMutation.isPending ? "animate-spin" : ""}`}
                          />
                        </button>
                      </SimpleTooltip>
                    )}
                    <SimpleTooltip content="Edit">
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(subscription)}
                        aria-label="Edit"
                        className="flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8"
                      >
                        <ChevronRight className="size-3.5" />
                      </button>
                    </SimpleTooltip>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </PaletteSection>
    </SubscriptionView>
  );
}
