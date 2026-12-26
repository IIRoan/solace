"use client";

import dynamic from "next/dynamic";
import { useSession } from "@/lib/auth-client";
import { useSearchParams } from "next/navigation";
import { getEventCalendarDate, occurrenceOfSeries } from "@workspace/calendar-core";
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
import { useCommandPalette } from "@/hooks/use-command-palette";
import { useCommandPalette as useCommandPaletteContext } from "@/components/command-palette-context";
import { useCalendarContext } from "@workspace/ui/components/calendar";
import { useCalendarPresentation } from "@/hooks/use-calendar-presentation";
import { useSettings } from "@/hooks/use-settings";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { useLinkedEvent } from "@/hooks/use-linked-event";
import { useMoveCalendarEvent } from "@/hooks/use-move-calendar-event";
import { RecurringScopeModal } from "@/components/command-palette/recurring-scope-modal";
import { LoadError } from "@/components/load-error";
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
  const { setCurrentDate } = useCalendarContext();
  const { settings, loading: settingsLoading } = useSettings();
  const handledPaletteRef = useRef<string | null>(null);

  useLinkedEvent({
    eventId,
    ready: !isPending && Boolean(session?.user) && !settingsLoading,
    load: async (id) => {
      const shown = calendarData.events.find((candidate) => candidate.id === id);
      if (shown) return shown;
      const event = await calendarApiService.getEvent(id);
      // An occurrence id loads its series row.
      return event.id === id ? event : occurrenceOfSeries(event, id);
    },
    show: (event) => {
      setCurrentDate(getEventCalendarDate(event, settings?.timezone));
      openEventEditor(event, { eventViewMode: "view" });
    },
  });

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
  const { isCalendarVisible } = useCalendarContext();
  const { settings, loading: settingsLoading } = useSettings();
  const timeFormat = useUserTimeFormat();
  const calendarData = useSharedCalendarData();
  const {
    defaultCalendarId,
    isAllInitialLoading,
    overlayContext,
    transformedEvents,
    workingDays,
  } = useCalendarPresentation({
    calendarData,
    settings,
    settingsLoading,
    isCalendarVisible,
  });
  const workspace = useCalendarWorkspaceReady();
  const { moveEvent, scopePrompt } = useMoveCalendarEvent(calendarData);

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
        events={transformedEvents}
        loading={settingsLoading}
        eventsLoading={calendarData.eventsLoading}
        loadError={
          calendarData.loadFailed ? (
            <LoadError title="Couldn't load your calendar" onRetry={calendarData.retryLoad} />
          ) : null
        }
        onMoveEvent={moveEvent}
        showWeekNumbers={settings?.showWeekNumbers}
        compactView={settings?.compactView}
        timeFormat={timeFormat}
        defaultEventDuration={settings?.defaultEventDuration}
        defaultCalendarId={defaultCalendarId}
        weekStartDay={settings?.weekStartDay}
        workingDays={workingDays}
        timezone={settings?.timezone}
        onEventEdit={openEventEditor}
        getCachedEventsForRange={calendarData.getCachedEventsForRange}
        subscribeToCachedEvents={calendarData.subscribeToCachedEvents}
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
