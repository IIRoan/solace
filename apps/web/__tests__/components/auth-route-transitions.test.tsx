/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";

const mockNextRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  forward: jest.fn(),
  prefetch: jest.fn(),
  refresh: jest.fn(),
};
let mockAuthNavigationPending = false;
let mockListsHref: string | undefined;
let mockListsChecking = false;
let mockNextEvent: {
  event: {
    id: string;
    title: string;
    start: Date;
    end: Date;
    calendarId: string;
  };
  calendar: null;
} | null = null;
let mockInboxSummary: {
  unreadCount: number;
  newest: {
    id: string;
    subject: string;
    from: { name?: string; email: string }[];
  } | null;
} = { unreadCount: 0, newest: null };
const mockNow = new Date("2026-12-14T18:00:00.000Z");

function MockContainer({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

jest.mock("next/navigation", () => ({
  useRouter: () => mockNextRouter,
  usePathname: () => globalThis.window.location.pathname,
  useSearchParams: () => new URLSearchParams(globalThis.window.location.search),
}));

jest.mock("@/lib/auth-client", () => ({ useSession: jest.fn() }));
jest.mock("@/lib/auth-navigation", () => ({
  completeAuthNavigation: jest.fn(),
  isAuthNavigationPending: () => mockAuthNavigationPending,
  beginAuthNavigation: (href: string) => {
    if (mockAuthNavigationPending) return null;
    mockAuthNavigationPending = true;
    return () => mockCompleteAuthNavigation(href);
  },
}));
jest.mock("@/lib/auth-local-state", () => ({
  signOutAndClearLocalState: jest.fn(),
}));
jest.mock("@workspace/ui/hooks", () => ({
  usePrefersReducedMotion: () => true,
  useIsMobile: () => false,
}));
jest.mock("lucide-react", () => ({
  CalendarDays: () => null,
  Mail: () => null,
  ChevronRight: () => null,
  List: () => null,
  LogOut: () => null,
}));
jest.mock("@/hooks/use-lists", () => ({
  useListsHref: () => mockListsHref,
  useListsAccessChecking: () => mockListsChecking,
}));
jest.mock("@/hooks/use-now", () => ({
  useNow: () => mockNow,
}));
jest.mock("@/hooks/use-next-event", () => ({
  useNextEvent: () => mockNextEvent,
}));
jest.mock("@/hooks/use-inbox-summary", () => ({
  useInboxSummary: () => mockInboxSummary,
}));
jest.mock("@/hooks/use-user-time-format", () => ({
  useUserTimeFormat: () => "24h",
}));
jest.mock("@/lib/profile-picture", () => ({
  resolveAvatarUrl: (image?: string | null) => image ?? undefined,
}));
jest.mock("@workspace/ui/components/layout", () => ({
  LogoMark: ({ label }: { label?: string }) => (
    <span role={label ? "img" : undefined} aria-label={label} />
  ),
  ThemeToggle: () => null,
}));
jest.mock("@workspace/ui/components/navigation", () => ({
  NavUser: ({
    onLogout,
    onOpenSettings,
  }: {
    onLogout?: () => void;
    onOpenSettings?: () => void;
  }) => (
    <div>
      <button type="button" aria-label="Settings" onClick={onOpenSettings}>
        Settings
      </button>
      <button type="button" aria-label="Sign out" onClick={onLogout}>
        Sign out
      </button>
    </div>
  ),
}));
jest.mock("@workspace/ui/components/ui", () => ({
  FORCE_LOADING_DESIGN_PREVIEW: false,
  PageLoadingOverlay: ({ isLoading }: { isLoading: boolean }) =>
    isLoading ? <div data-testid="loading-overlay">Loading</div> : null,
  DashboardSkeleton: () => <div>Loading calendar</div>,
}));
jest.mock("@workspace/ui/components/ui/logo-spinner", () => ({
  FORCE_LOADING_DESIGN_PREVIEW: false,
  PageLoadingOverlay: ({ isLoading }: { isLoading: boolean }) =>
    isLoading ? <div data-testid="loading-overlay">Loading</div> : null,
}));
jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    "aria-label": ariaLabel,
  }: React.ComponentProps<"button">) => (
    <button onClick={onClick} aria-label={ariaLabel}>
      {children}
    </button>
  ),
}));
jest.mock("@workspace/ui/components/ui/tooltip", () => ({
  SimpleTooltip: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: (props: React.ComponentProps<"a">) => (
    <a {...props}>{props.children}</a>
  ),
}));
jest.mock("@/components/landing/warp-cta", () => ({
  WarpCta: () => null,
}));
jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () => () => null,
}));
jest.mock("@/components/landing/landing-navbar", () => ({
  LandingNavbar: () => null,
}));
jest.mock("@/components/landing/landing-sign-in-button", () => ({
  LandingSignInButton: () => null,
}));
jest.mock("@workspace/ui/components", () => ({
  MobileCalendarWrapper: () => null,
}));
jest.mock("@workspace/ui/components/calendar", () => ({
  useCalendarContext: () => ({}),
}));
jest.mock("@/components/command-palette-context", () => ({
  CommandPaletteProvider: MockContainer,
  useCommandPalette: () => ({
    openCalendarManagement: jest.fn(),
    openPalette: jest.fn(),
    openEventEditor: jest.fn(),
  }),
}));
jest.mock("@/components/calendar-data-provider", () => ({
  CalendarDataProvider: MockContainer,
  useSharedCalendarData: () => ({ calendars: [], events: [] }),
}));
jest.mock("@/components/riftbound-calendar-sync", () => ({
  RiftboundCalendarSync: () => null,
}));
jest.mock("@/hooks/use-subscriptions", () => ({
  useFeedSyncWhileOpen: () => undefined,
}));
jest.mock("@/components/calendar-provider-wrapper", () => ({
  CalendarProviderWrapper: MockContainer,
}));
jest.mock("@/components/calendar-search", () => ({
  CalendarSearchDrawer: () => null,
}));
jest.mock("@/components/calendar-with-data", () => ({
  CalendarWithData: () => null,
}));
jest.mock("@/components/settings-provider", () => ({
  SettingsProvider: jest.fn(MockContainer),
}));
jest.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({ settings: null }),
}));
jest.mock("@/hooks/use-calendar-presentation", () => ({
  useCalendarPresentation: jest.fn(),
}));
jest.mock("@/hooks/use-move-calendar-event", () => ({
  useMoveCalendarEvent: jest.fn(),
}));
jest.mock("@/hooks/use-calendar-url-sync", () => ({
  useCalendarUrlSync: () => {},
}));
jest.mock("@/components/command-palette/recurring-scope-modal", () => ({
  RecurringScopeModal: () => null,
}));

import { useSession } from "@/lib/auth-client";
import { completeAuthNavigation } from "@/lib/auth-navigation";
import { signOutAndClearLocalState } from "@/lib/auth-local-state";
import { renderToString } from "react-dom/server";
import { CalendarShell } from "@/app/(app)/calendar/_client";
import { SettingsProvider } from "@/components/settings-provider";
import { HomeAppClient } from "@/app/(app)/home/home-client";
import { HomePageClient } from "@/app/home-page-client";
import { LandingSessionRedirect } from "@/components/landing/landing-session-redirect";
import { RouteTransitionProvider } from "@/components/route-transition-provider";
import { authSessionDataFixture } from "@/__tests__/mocks/auth-session";

const mockUseSession = jest.mocked(useSession);
const mockCompleteAuthNavigation = jest.mocked(completeAuthNavigation);
const mockSignOutAndClearLocalState = jest.mocked(signOutAndClearLocalState);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function setSession(
  data: ReturnType<typeof useSession>["data"],
  isPending = false,
) {
  mockUseSession.mockReturnValue({
    data,
    isPending,
    isRefetching: false,
    error: null,
    refetch: jest.fn(() => Promise.resolve()),
  });
}

describe("auth redirects with route transitions", () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
    mockAuthNavigationPending = false;
    mockListsHref = undefined;
    mockListsChecking = false;
    mockNextEvent = null;
    mockInboxSummary = { unreadCount: 0, newest: null };
    mockNextRouter.push.mockReset();
    jest.useFakeTimers();
    window.history.replaceState(null, "", "/home");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockCompleteAuthNavigation.mockReset();
    mockCompleteAuthNavigation.mockImplementation(() => {
      // Stop a broken passive-effect loop before it can hang the test runner.
      if (mockCompleteAuthNavigation.mock.calls.length > 3) {
        throw new Error(
          "Auth navigation repeated before the page could unload",
        );
      }
    });
    mockSignOutAndClearLocalState.mockReset();
    setSession(authSessionDataFixture);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.useRealTimers();
  });

  function renderPage(page: React.ReactNode, strict = false) {
    const content = (
      <QueryClientProvider client={queryClient}>
        <RouteTransitionProvider>{page}</RouteTransitionProvider>
      </QueryClientProvider>
    );
    act(() =>
      root.render(
        strict ? <React.StrictMode>{content}</React.StrictMode> : content,
      ),
    );
  }

  it("offers the meadow only for the matching home layout and keeps both scrims", () => {
    renderPage(<HomeAppClient />);
    const sources = Array.from(container.querySelectorAll("[data-home-wallpaper] picture source"));
    expect(sources.map((source) => source.getAttribute("media"))).toEqual([
      "(width < 64rem)",
      "(width >= 64rem)",
    ]);
    for (const source of sources) {
      expect(source.getAttribute("srcset")).toContain("/wallpapers/meadow-2538.webp 2538w");
      expect(source.nextElementSibling?.getAttribute("src")).toMatch(/^data:/);
    }
    expect(sources[0]?.getAttribute("sizes")).toContain("100vw");
    expect(sources[1]?.getAttribute("sizes")).toContain("235vh");
    const shades = container.querySelectorAll<HTMLElement>("[data-home-wallpaper-shade]");
    expect(shades).toHaveLength(2);
    expect(shades[0]?.classList.contains("bg-foreground/30")).toBe(true);
    expect(shades[0]?.classList.contains("dark:bg-background/30")).toBe(true);
    expect(shades[1]?.classList.contains("bg-background/30")).toBe(true);
    for (const shade of shades) {
      expect(shade.style.backgroundImage).toContain("linear-gradient");
      expect(shade.style.backgroundColor).toBe("");
    }
  });

  it("redirects once when the home session disappears on logout", () => {
    renderPage(<HomeAppClient />);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setSession(null);
    renderPage(<HomeAppClient />);

    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledWith("/login");
    expect(
      container.querySelector('[data-testid="loading-overlay"]'),
    ).not.toBeNull();

    renderPage(<HomeAppClient />);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("waits for the Lists access check so Lists enters with Calendar and Mail", () => {
    mockListsChecking = true;
    renderPage(<HomeAppClient />);
    expect(container.textContent).not.toContain("Calendar");

    mockListsChecking = false;
    mockListsHref = "/lists";
    renderPage(<HomeAppClient />);
    expect(container.querySelector('a[href="/lists"]')?.textContent).toContain("Lists");
  });

  it("shows live next-event and unread-mail summaries on home and routes Settings from NavUser", () => {
    mockNextEvent = {
      event: {
        id: "ev-1",
        title: "Dinner with Maya",
        start: new Date("2026-12-14T19:30:00.000Z"),
        end: new Date("2026-12-14T21:00:00.000Z"),
        calendarId: "cal-1",
      },
      calendar: null,
    };
    mockInboxSummary = {
      unreadCount: 2,
      newest: {
        id: "msg-1",
        subject: "Saturday market?",
        from: [{ name: "Maya Lindqvist", email: "maya@example.com" }],
      },
    };
    renderPage(<HomeAppClient />);

    expect(container.querySelector('a[href="/calendar"]')?.textContent).toContain(
      "Dinner with Maya",
    );
    const mailLink = container.querySelector('a[href="/mail"]')?.textContent ?? "";
    expect(mailLink).toContain("2 unread");
    expect(mailLink).toContain("Maya Lindqvist — Saturday market?");

    const settingsButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Settings"]',
    );
    if (!settingsButton) throw new Error("Missing settings button");
    act(() => settingsButton.click());
    expect(mockNextRouter.push).toHaveBeenCalledWith("/settings?from=%2Fhome", undefined);
  });

  it("waits for the session check before redirecting an unauthenticated visitor", () => {
    setSession(null, true);
    renderPage(<HomeAppClient />);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setSession(null);
    renderPage(<HomeAppClient />);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("asks before a sign-out from home would drop a change that is still being saved", async () => {
    mockSignOutAndClearLocalState.mockResolvedValue(undefined);
    void queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: () => new Promise(() => {}) })
      .execute(undefined);
    renderPage(<HomeAppClient />);
    const press = async (label: string, scope: ParentNode = document) => {
      const button = [...scope.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === label,
      );
      if (!button) throw new Error(`Missing ${label}`);
      await act(async () => button.click());
    };

    await press("Sign out", container);
    const question = document.querySelector('[role="dialog"]');
    expect(question?.textContent).toContain("Sign out?");
    expect(mockSignOutAndClearLocalState).not.toHaveBeenCalled();

    await press("Cancel");
    expect(mockSignOutAndClearLocalState).not.toHaveBeenCalled();

    await press("Sign out", container);
    const asked = document.querySelector('[role="dialog"]');
    if (!asked) throw new Error("Missing the question");
    await press("Sign out", asked);
    expect(mockSignOutAndClearLocalState).toHaveBeenCalledTimes(1);
  });

  it("completes a pending home logout in Strict Mode without restarting the redirect", async () => {
    let finishSignOut = () => {};
    mockSignOutAndClearLocalState.mockReturnValue(
      new Promise<void>((resolve) => {
        finishSignOut = resolve;
      }),
    );
    renderPage(<HomeAppClient />, true);
    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Sign out"]',
    );
    if (!button) throw new Error("Missing sign-out button");

    act(() => button.click());
    expect(mockSignOutAndClearLocalState).toHaveBeenCalledTimes(1);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setSession(null);
    renderPage(<HomeAppClient />, true);
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    await act(async () => finishSignOut());
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([["/login"]]);
    renderPage(<HomeAppClient />, true);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("still redirects after a second session loss following a new sign-in", () => {
    renderPage(<HomeAppClient />);
    setSession(null);
    renderPage(<HomeAppClient />);

    setSession(authSessionDataFixture);
    renderPage(<HomeAppClient />);
    setSession(null);
    renderPage(<HomeAppClient />);

    expect(mockCompleteAuthNavigation.mock.calls).toEqual([
      ["/login"],
      ["/login"],
    ]);
  });

  it("redirects Calendar once on logout in Strict Mode and preserves the current URL", () => {
    window.history.replaceState(null, "", "/calendar?view=week");
    renderPage(
      <CalendarShell>
        <div>Calendar content</div>
      </CalendarShell>,
      true,
    );
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();
    expect(SettingsProvider).not.toHaveBeenCalled();

    setSession(null);
    renderPage(
      <CalendarShell>
        <div>Calendar content</div>
      </CalendarShell>,
      true,
    );
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([
      ["/login?next=%2Fcalendar%3Fview%3Dweek"],
    ]);
    renderPage(
      <CalendarShell>
        <div>Calendar content</div>
      </CalendarShell>,
      true,
    );
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("waits for Calendar auth to resolve and keeps deep links in the login return URL", () => {
    window.history.replaceState(null, "", "/calendar?eventId=event-1");
    setSession(null, true);
    renderPage(
      <CalendarShell>
        <div>Calendar content</div>
      </CalendarShell>,
    );
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();

    setSession(null);
    renderPage(
      <CalendarShell>
        <div>Calendar content</div>
      </CalendarShell>,
    );
    expect(mockCompleteAuthNavigation.mock.calls).toEqual([
      ["/login?next=%2Fcalendar%3FeventId%3Devent-1"],
    ]);
  });

  it("redirects an authenticated landing-page visitor once while navigation is pending", () => {
    window.history.replaceState(null, "", "/");
    renderPage(<LandingSessionRedirect />);

    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledWith("/home");
    expect(
      container.querySelector('[data-testid="loading-overlay"]'),
    ).not.toBeNull();

    setSession({
      ...authSessionDataFixture,
      user: { ...authSessionDataFixture.user },
    });
    renderPage(<LandingSessionRedirect />);
    expect(mockCompleteAuthNavigation).toHaveBeenCalledTimes(1);
  });

  it("leaves the landing page uncovered while the session loads or after logout", () => {
    window.history.replaceState(null, "", "/");
    setSession(null, true);
    renderPage(<LandingSessionRedirect />);
    expect(container.innerHTML).toBe("");

    setSession(null);
    renderPage(<LandingSessionRedirect />);
    expect(container.innerHTML).toBe("");
    expect(mockCompleteAuthNavigation).not.toHaveBeenCalled();
  });

  it("server-renders the landing content without waiting for a session", () => {
    setSession(null, true);
    mockUseSession.mockClear();
    const html = renderToString(
      <RouteTransitionProvider>
        <HomePageClient />
      </RouteTransitionProvider>,
    );

    expect(html).toContain("Calendar and mail, without the noise.");
    expect(html).toContain("Privacy commitments");
    expect(html).not.toContain("loading-overlay");
    expect(mockUseSession).not.toHaveBeenCalled();
  });
});
