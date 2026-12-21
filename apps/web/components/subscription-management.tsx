"use client";

import { useSharedCalendarData } from "@/components/calendar-data-provider";
import {
  useCreateSubscriptionMutation,
  useDeleteSubscriptionMutation,
  useSubscriptions,
  useSyncSubscriptionMutation,
  useUpdateSubscriptionMutation,
} from "@/hooks/use-subscriptions";
import type { CalendarSubscription } from "@workspace/calendar-core";
import { useState } from "react";
import type { PaletteView } from "./command-palette/constants";
import { IcsImportPanel } from "./ics-import-panel";

import type { ReactNode } from "react";
import { AddFeedView } from "./subscription-management/add-feed-view";
import { HolidayCalendarsView } from "./subscription-management/holiday-calendars-view";
import { SubscriptionDeleteDialog } from "./subscription-management/subscription-delete-dialog";
import { SubscriptionEditView } from "./subscription-management/subscription-edit-view";
import { SubscriptionListView } from "./subscription-management/subscription-list-view";
import type {
  PendingSubscriptionDeletion,
  SubscriptionViewProps,
} from "./subscription-management/subscription-shared";
interface SubscriptionManagementProps {
  open: boolean;
  onBack?: () => void;
  currentView: PaletteView;
  onNavigateTo: (view: PaletteView) => void;
  initialEditCalendarId?: string;
  fromCalendars?: boolean;
}

export function SubscriptionManagement({
  open,
  onBack,
  currentView,
  onNavigateTo,
  initialEditCalendarId,
  fromCalendars,
}: SubscriptionManagementProps) {
  const { calendars, refetchCalendars } = useSharedCalendarData();
  const {
    data: subscriptions = [],
    isLoading: isLoadingSubscriptions,
    error: queryError,
    refetch,
  } = useSubscriptions(open);
  const [internalEditCalendarId, setInternalEditCalendarId] = useState<
    string | undefined
  >(undefined);
  const [pendingDelete, setPendingDelete] =
    useState<PendingSubscriptionDeletion>(null);
  const goBackToMain = () => onBack?.();
  const editTargetCalendarId = initialEditCalendarId ?? internalEditCalendarId;
  const createMutation = useCreateSubscriptionMutation({
    refetchCalendars,
    onCreated: goBackToMain,
  });
  const deleteMutation = useDeleteSubscriptionMutation({
    refetchCalendars,
    onDeleted: () => {
      if (currentView === "subscriptions-edit") goBackToMain();
    },
  });
  const syncMutation = useSyncSubscriptionMutation({
    refetchCalendars,
    subscriptions,
  });
  const updateMutation = useUpdateSubscriptionMutation({
    refetchCalendars,
    onUpdated: goBackToMain,
  });
  const loading =
    isLoadingSubscriptions ||
    createMutation.isPending ||
    deleteMutation.isPending ||
    syncMutation.isPending ||
    updateMutation.isPending;
  const onEdit = (subscription: CalendarSubscription) => {
    setInternalEditCalendarId(subscription.calendar.id);
    onNavigateTo("subscriptions-edit");
  };
  const onDelete = (subscription: CalendarSubscription) =>
    setPendingDelete({ id: subscription.id, name: subscription.name });
  const onRetry = () => {
    void refetch().catch(() => undefined);
  };
  const common: SubscriptionViewProps = {
    calendars,
    subscriptions,
    refetchCalendars,
    onBack: goBackToMain,
    onDelete,
    loading,
    queryError,
    onRetry,
    createMutation,
    updateMutation,
    syncMutation,
  };
  let view: ReactNode = null;
  switch (currentView) {
    case "subscriptions":
      view = (
        <SubscriptionListView
          {...common}
          backLabel={fromCalendars ? "Calendars and feeds" : undefined}
          isLoadingSubscriptions={isLoadingSubscriptions}
          onEdit={onEdit}
          onNavigateTo={onNavigateTo}
        />
      );
      break;
    case "subscriptions-add-feed":
      view = <AddFeedView {...common} />;
      break;
    case "subscriptions-holidays":
      view = <HolidayCalendarsView {...common} />;
      break;
    case "subscriptions-import-ics":
      view = <IcsImportPanel calendars={calendars} onBack={goBackToMain} />;
      break;
    case "subscriptions-edit":
      if (editTargetCalendarId)
        view = (
          <SubscriptionEditView
            key={editTargetCalendarId}
            {...common}
            backLabel={fromCalendars ? "Calendars and feeds" : "Subscriptions"}
            calendarId={editTargetCalendarId}
          />
        );
      break;
  }
  return (
    <>
      {view}
      <SubscriptionDeleteDialog
        pendingDelete={pendingDelete}
        setPendingDelete={setPendingDelete}
        onConfirm={deleteMutation.mutate}
      />
    </>
  );
}
