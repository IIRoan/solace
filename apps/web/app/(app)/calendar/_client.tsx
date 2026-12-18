"use client";

import dynamic from "next/dynamic";
import { useSession } from "@/lib/auth-client";
import { useSearchParams } from "next/navigation";
import { createLogger } from "@workspace/logger";
import {
  completeAuthNavigation,
  isAuthNavigationPending,
} from "@/lib/auth-navigation";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import {
  FORCE_LOADING_DESIGN_PREVIEW,
  DashboardSkeleton,
  MobileCalendarSkeleton,
  PageLoadingOverlay,
} from "@workspace/ui/components/ui";
import { MobileCalendarWrapper } from "@workspace/ui/components";
import { CommandPaletteProvider } from "@/components/command-palette-context";
import {
  CalendarDataProvider,
  useSharedCalendarData,
} from "@/components/calendar-data-provider";
import { CalendarColumn, CalendarHeader } from "@/components/calendar-column";
import { CalendarEventPanel } from "@/components/calendar-event-panel";
import { CalendarProviderWrapper } from "@/components/calendar-provider-wrapper";
import { CalendarWithData } from "@/components/calendar-with-data";
import {
  CalendarWorkspaceReadyProvider,
  useCalendarWorkspaceReady,
} from "@/components/calendar-workspace-ready";
import { SettingsProvider } from "@/components/settings-provider";
import { useCommandPalette } from "@/hooks/use-command-palette";
import { useCommandPalette as useCommandPaletteContext } from "@/components/command-palette-context";
import { useCalendarContext } from "@workspace/ui/components/calendar";
import { useCalendarPresentation } from "@/hooks/use-calendar-presentation";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { useRecurringMovePrompt } from "@/hooks/use-recurring-move-prompt";
import { RecurringScopeModal } from "@/components/command-palette/recurring-scope-modal";
import { RiftboundCalendarSync } from "@/components/riftbound-calendar-sync";
import { useFeedSyncWhileOpen } from "@/hooks/use-subscriptions";
import { calendarApiService } from "@/lib/calendar-api-service";
import { CALENDAR_HOME_PATH } from "@/lib/app-routes";
import { createDraftCalendarEvent } from "@/lib/calendar-event-drafts";
import { takeNewEventSeed, type NewEventSeed } from "@/lib/new-event-seed";
import { readCalendarLinkSearchParams } from "./calendar-link-params";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  Suspense,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useIsMobile } from "@workspace/ui/hooks";
import { useCalendarUrlSync } from "@/hooks/use-calendar-url-sync";
import { ConnectionStatusCard } from "@/components/workspace/connection-status-card";
import { NextMailCard } from "@/components/workspace/next-mail-card";
import { CalendarSearchDrawer } from "@/components/calendar-search";

const log = createLogger("calendar");

// The settings menu brings every settings page with it, so it loads after the calendar is showing.
const CommandPalette = dynamic(
  () => import("@/components/command-palette/command-palette").then((m) => m.CommandPalette),
  { ssr: false },
);

const KeyboardPaletteContext = createContext<{
  openPalette: () => void;
} | null>(null);

function MobileCalendarLoadingScreen({
  messageContext,
}: {
  messageContext: "CALENDAR_LOAD" | "SETTINGS_LOAD" | "DATA_SYNC";
}) {
  return (
    <>
      <MobileCalendarSkeleton />
      <PageLoadingOverlay
        isLoading={true}
        messageContext={messageContext}
        enableCycling={true}
      />
    </>
  );
}

function CalendarUrlSyncWrapper() {
  useCalendarUrlSync();
  return null;
}

function CalendarSearchParamHandlers() {
  const searchParams = useSearchParams();
  const { eventId, palette } = readCalendarLinkSearchParams(searchParams);
  const keyboardPalette = use(KeyboardPaletteContext);
  const { data: session, isPending } = useSession();
  const { openEventEditor } = useCommandPaletteContext();
  const calendarData = useSharedCalendarData();
  const handledEventIdRef = useRef<string | null>(null);
  const handledPaletteRef = useRef<string | null>(null);

  useEffect(() => {
    if (!eventId || handledEventIdRef.current === eventId) {
      return;
    }

    if (isPending || !session?.user) {
      return;
    }

    let cancelled = false;
    handledEventIdRef.current = eventId;

    const openLinkedEvent = async () => {
      const existingEvent = calendarData.events.find(
        (event) => event.id === eventId,
      );
      const event =
        existingEvent || (await calendarApiService.getEvent(eventId));

      if (cancelled) {
        return;
      }

      if (event?.start) {
        calendarData.setMonth(new Date(event.start));
      }

      openEventEditor(event, { eventViewMode: "view" });
    };

    void openLinkedEvent().catch((error: unknown) => {
      log.error("Failed to open event from email link:", error);
    });

    return () => {
      cancelled = true;
    };
  }, [eventId, isPending, session?.user, calendarData, openEventEditor]);

  useEffect(() => {
    if (!palette || handledPaletteRef.current === palette) {
      return;
    }

    if (isPending || !session?.user) {
      return;
    }

    handledPaletteRef.current = palette;
    keyboardPalette?.openPalette();
  }, [palette, isPending, session?.user, keyboardPalette]);

  return null;
}

/** Opens the new event Mail or Lists asked for: Mail's person as a guest, or a list idea's title and place. */
function NewEventSeedHandler() {
  const { openEventEditor } = useCommandPaletteContext();
  const { settings, loading: settingsLoading } = useSettings();
  const { calendars } = useSharedCalendarData();
  const ready = !settingsLoading && calendars.length > 0;
  const openFor = useEffectEvent(({ guest, title, location }: NewEventSeed) => {
    const draft = createDraftCalendarEvent({
      defaultCalendarId: settings?.defaultCalendarId,
      fallbackCalendarId: calendars[0]?.id,
      durationMinutes: settings?.defaultEventDuration,
    });
    const participants = guest
      ? [
          {
            id: "",
            eventId: "",
            email: guest.email,
            displayName: guest.name ?? null,
            role: "attendee" as const,
            status: "pending" as const,
          },
        ]
      : undefined;
    openEventEditor(
      { ...draft, title: title ?? draft.title, ...(location ? { location } : {}), ...(participants ? { participants } : {}) },
      { eventViewMode: "edit" },
    );
  });

  useEffect(() => {
    if (!ready) return;
    const seed = takeNewEventSeed();
    if (seed) openFor(seed);
  }, [ready]);

  return null;
}

function MobileLayoutContent() {
  const { openCalendarManagement, openEventEditor } = useCommandPaletteContext();
  const [searchOpen, setSearchOpen] = useState(false);
  const { isCalendarVisible, currentDate, currentView } = useCalendarContext();
  const { settings, loading: settingsLoading } = useSettings();
  const timeFormat = useUserTimeFormat();
  const calendarData = useSharedCalendarData();
  const {
    defaultCalendarId,
    initialView,
    isAllInitialLoading,
    overlayContext,
    transformedEvents,
    workingDays,
  } = useCalendarPresentation({
    calendarData,
    settings,
    settingsLoading,
    isCalendarVisible,
    currentDate,
    currentView,
  });
  const workspace = useCalendarWorkspaceReady();
  const { moveRecurringEvent, scopePrompt } = useRecurringMovePrompt(
    calendarData.editRecurringEvent,
  );

  useEffect(() => {
    if (FORCE_LOADING_DESIGN_PREVIEW || isAllInitialLoading) {
      return;
    }
    workspace?.markReady();
  }, [isAllInitialLoading, workspace]);

  if (FORCE_LOADING_DESIGN_PREVIEW) {
    return (
      <MobileCalendarLoadingScreen
        messageContext={overlayContext ?? "CALENDAR_LOAD"}
      />
    );
  }

  return (
    <>
      <MobileCalendarWrapper
        header={<CalendarHeader className="h-[60px] px-4" />}
        footer={
          <>
            <ConnectionStatusCard className="mb-2" />
            <NextMailCard className="bg-muted" />
          </>
        }
        onOpenCalendarManagement={openCalendarManagement}
        onOpenSearch={() => setSearchOpen(true)}
        initialView={initialView}
        events={transformedEvents}
        categories={calendarData.categories}
        loading={settingsLoading}
        eventsLoading={calendarData.eventsLoading}
        error={calendarData.error}
        onCreateEvent={calendarData.createEvent}
        onUpdateEvent={calendarData.updateEvent}
        onMoveRecurringEvent={moveRecurringEvent}
        onCreateCategory={calendarData.createCategory}
        onDateRangeChange={calendarData.setDateRange}
        showWeekNumbers={settings?.showWeekNumbers}
        compactView={settings?.compactView}
        timeFormat={timeFormat}
        defaultEventDuration={settings?.defaultEventDuration}
        defaultCalendarId={defaultCalendarId}
        weekStartDay={settings?.weekStartDay}
        workingDays={workingDays}
        timezone={settings?.timezone}
        onLoadNotifications={calendarData.loadNotifications}
        onUpdateNotifications={calendarData.updateNotifications}
        onEventEdit={openEventEditor}
        getCachedEventsForRange={calendarData.getCachedEventsForRange}
        prefetchRange={calendarData.prefetchRange}
        keyboardShortcuts={settings?.keyboardShortcuts !== false}
      />
      <CalendarEventPanel events={transformedEvents} />
      <RecurringScopeModal action="edit" {...scopePrompt} />
      <CalendarSearchDrawer open={searchOpen} onOpenChange={setSearchOpen} />
    </>
  );
}

export function CalendarPageContent() {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const { data: session, isPending } = useSession();
  const isMobile = useIsMobile();

  if (!mounted || isPending || !session?.user) {
    return <DashboardSkeleton />;
  }

  return isMobile ? (
    <MobileLayoutContent />
  ) : (
    <div className="flex h-dvh gap-4 overflow-hidden p-3.5">
      <CalendarColumn className="w-[clamp(280px,24vw,362px)] shrink-0" />
      <main className="flex min-w-0 flex-1">
        <CalendarWithData />
      </main>
    </div>
  );
}

export function CalendarShell({ children }: { children: ReactNode }) {
  const { data: session, isPending } = useSession();
  const router = useSmoothRouter();
  const {
    open: commandPaletteOpen,
    setOpen: setCommandPaletteOpen,
    openPalette,
  } = useCommandPalette();
  const hasSession = Boolean(session?.user);
  const showAuthGate = isPending || !hasSession;
  useFeedSyncWhileOpen(hasSession);
  const redirectToLogin = useEffectEvent(() => {
    if (isAuthNavigationPending()) return;
    const currentPath =
      typeof window !== "undefined"
        ? `${window.location.pathname}${window.location.search}`
        : CALENDAR_HOME_PATH;
    const loginPath = "/login";
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation(
      `${loginPath}?next=${encodeURIComponent(currentPath)}`,
    );
  });

  useEffect(() => {
    if (!isPending && !hasSession) {
      redirectToLogin();
    }
  }, [isPending, hasSession]);

  const keyboardPaletteValue = { openPalette };

  return (
    <CalendarWorkspaceReadyProvider>
      <KeyboardPaletteContext.Provider value={keyboardPaletteValue}>
        {showAuthGate ? (
          <>
            <DashboardSkeleton />
            <div className="hidden">{children}</div>
          </>
        ) : (
          <SettingsProvider>
            <CalendarDataProvider>
              <CalendarProviderWrapper>
                <RiftboundCalendarSync />
                <CommandPaletteProvider CommandPaletteComponent={CommandPalette}>
                  <Suspense fallback={null}>
                    <CalendarUrlSyncWrapper />
                    <CalendarSearchParamHandlers />
                    <NewEventSeedHandler />
                  </Suspense>

                  {children}
                </CommandPaletteProvider>

                <CommandPalette
                  open={commandPaletteOpen}
                  onOpenChange={setCommandPaletteOpen}
                />
              </CalendarProviderWrapper>
            </CalendarDataProvider>
          </SettingsProvider>
        )}
        <CalendarWorkspaceLoadingOverlay authPending={showAuthGate} />
      </KeyboardPaletteContext.Provider>
    </CalendarWorkspaceReadyProvider>
  );
}

function CalendarWorkspaceLoadingOverlay({
  authPending,
}: {
  authPending: boolean;
}) {
  const workspace = useCalendarWorkspaceReady();

  return (
    <PageLoadingOverlay
      isLoading={authPending || !workspace?.isReady}
      messageContext={authPending ? "AUTH_FLOW" : "CALENDAR_LOAD"}
      enableCycling={true}
      priority
    />
  );
}
