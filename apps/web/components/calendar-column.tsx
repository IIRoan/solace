"use client";

import { Plus } from "lucide-react";
import { CalendarList, WorkspaceHeader } from "@workspace/ui/components/layout";
import { SidebarCalendar } from "@workspace/ui/components/navigation";
import { useCalendarContext } from "@workspace/ui/components/calendar";
import { cn } from "@workspace/ui/lib/utils";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useCommandPalette } from "@/components/command-palette-context";
import { UpcomingAgenda } from "@/components/upcoming-agenda";
import { ConnectionStatusCard } from "@/components/workspace/connection-status-card";
import { NextMailCard } from "@/components/workspace/next-mail-card";
import { SignOutPrompt, useSignOutPrompt } from "@/components/workspace/sign-out-prompt";
import { useDashboardUserActions } from "@/hooks/use-dashboard-user-actions";
import { useInboxSummary } from "@/hooks/use-inbox-summary";
import { useListsHref } from "@/hooks/use-lists";
import { useSettings } from "@/hooks/use-settings";
import { useSession } from "@/lib/auth-client";
import { resolveAvatarUrl } from "@/lib/profile-picture";

/** The app title with New event and the account; the phone calendar shows it alone above the grid. */
export function CalendarHeader({ className }: { className?: string }) {
  const { data: session } = useSession();
  const { openEventEditor, openPalette } = useCommandPalette();
  const { settings } = useSettings();
  const calendarData = useSharedCalendarData();
  const { unreadCount } = useInboxSummary();
  const listsHref = useListsHref();
  const { handleLogout, openNewEventEditor } = useDashboardUserActions({
    defaultCalendarId: settings?.defaultCalendarId,
    fallbackCalendarId: calendarData.calendars?.[0]?.id,
    defaultEventDuration: settings?.defaultEventDuration,
    openEventEditor,
  });
  const { requestSignOut, signOutPrompt } = useSignOutPrompt(
    () => void handleLogout().catch(() => undefined),
  );

  return (
    <>
      <WorkspaceHeader
        activeApp="calendar"
        unreadMail={unreadCount}
        user={{
          name: session?.user.name || "Unknown User",
          email: session?.user.email || "",
          avatar: resolveAvatarUrl(session?.user.image),
        }}
        onLogout={requestSignOut}
        onOpenSettings={openPalette}
        listsHref={listsHref}
        primaryAction={{
          label: "New event",
          icon: <Plus aria-hidden className="size-[21px]" />,
          onClick: openNewEventEditor,
        }}
        className={className}
      />
      <SignOutPrompt {...signOutPrompt} />
    </>
  );
}

/** Calendar's left column: the month, what comes next and the calendars to show. */
export function CalendarColumn({ className }: { className?: string }) {
  const { openCalendarManagement } = useCommandPalette();
  const { calendars } = useCalendarContext();
  const { settings } = useSettings();
  const calendarData = useSharedCalendarData();

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <CalendarHeader className="h-[74px] pt-1 pr-1 pl-3.5" />
      {/* Positioned, so text only screen readers get scrolls with it instead of making the page itself scroll. */}
      <div className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-width:none]">
        <SidebarCalendar
          className="px-3.5 pb-2"
          getCachedEventsForRange={calendarData.getCachedEventsForRange}
          subscribeToCachedEvents={calendarData.subscribeToCachedEvents}
          prefetchRange={calendarData.prefetchRange}
          weekStartDay={settings?.weekStartDay}
          timezone={settings?.timezone}
        />
        <UpcomingAgenda />
        <CalendarList className="pt-2" calendars={calendars} onManage={openCalendarManagement} />
      </div>
      <ConnectionStatusCard className="mt-2" />
      <NextMailCard className="mt-2" />
    </div>
  );
}
