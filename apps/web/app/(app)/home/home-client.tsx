"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, type CSSProperties } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  formatClockTime,
  formatEventCountdown,
  formatInUserTimezone,
  resolveTimezone,
  type CalendarEvent,
  type TimeFormat,
} from "@workspace/calendar-core";
import { LogoMark } from "@workspace/ui/components/layout";
import { NavUser } from "@workspace/ui/components/navigation";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { MOTION_EASING, revealSequence } from "@workspace/ui/lib/motion";
import { formatAddress } from "@/components/mail/mail-helpers";
import { useInboxSummary } from "@/hooks/use-inbox-summary";
import { useListsAccessChecking, useListsHref } from "@/hooks/use-lists";
import { useNextEvent } from "@/hooks/use-next-event";
import { useNow } from "@/hooks/use-now";
import { useSettings } from "@/hooks/use-settings";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { useUserTimeFormat } from "@/hooks/use-user-time-format";
import { CALENDAR_HOME_PATH, HOME_PATH, MAIL_HOME_PATH, SETTINGS_PATH } from "@/lib/app-routes";
import { useSession } from "@/lib/auth-client";
import { signOutAndClearLocalState } from "@/lib/auth-local-state";
import {
  beginAuthNavigation,
  completeAuthNavigation,
  isAuthNavigationPending,
} from "@/lib/auth-navigation";
import { resolveAvatarUrl } from "@/lib/profile-picture";

interface HomeWorkspaceItem {
  href: string;
  label: string;
  detail: string;
  badge?: number;
}

const MOBILE_SKY_SCRIM_STYLE: CSSProperties = {
  // repo-rules-allow theme-tokens-only: photo scrim fading /assets/wallpaper3.jpeg into the bare canvas, not a styled UI surface.
  backgroundImage: "linear-gradient(to bottom, color-mix(in oklch, var(--background) 10%, transparent) 0%, color-mix(in oklch, var(--background) 46%, transparent) 52%, var(--background) 100%)",
};

const DESKTOP_WALLPAPER_SCRIM_STYLE: CSSProperties = {
  // repo-rules-allow theme-tokens-only: photo scrim over /assets/wallpaper3.jpeg for date legibility, not a styled UI surface.
  backgroundImage: "linear-gradient(to top, color-mix(in oklch, var(--background) 62%, transparent) 0%, color-mix(in oklch, var(--background) 6%, transparent) 45%, color-mix(in oklch, var(--background) 14%, transparent) 100%)",
};

function formatTimeOfDay(now: Date, timezone: string): string {
  const hour = Number(formatInUserTimezone(now, timezone, "H"));
  if (hour < 12) return " morning";
  if (hour < 17) return " afternoon";
  return " evening";
}

function formatNextEventSummary(
  event: CalendarEvent,
  now: Date,
  timezone: string,
  timeFormat: TimeFormat,
): string {
  const title = event.title || "Untitled event";
  const countdown = formatEventCountdown(event.start, event.end, now);
  if (countdown === "now") {
    return `${title} · Until ${formatClockTime(event.end, timezone, timeFormat)}`;
  }
  const time = formatClockTime(event.start, timezone, timeFormat);
  const sameDay =
    formatInUserTimezone(event.start, timezone, "yyyy-MM-dd") ===
    formatInUserTimezone(now, timezone, "yyyy-MM-dd");
  return sameDay
    ? `${title} · ${time}`
    : `${title} · ${formatInUserTimezone(event.start, timezone, "EEE")} ${time}`;
}

export function HomeAppClient() {
  const { data: session, isPending } = useSession();
  const router = useSmoothRouter();
  const prefersReducedMotion = usePrefersReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const listsHref = useListsHref();
  const listsChecking = useListsAccessChecking();
  const now = useNow();
  const nextEvent = useNextEvent(now);
  const { unreadCount, newest } = useInboxSummary();
  const { settings } = useSettings();
  const timeFormat = useUserTimeFormat();

  const handleSignOut = () => {
    const finishNavigation = beginAuthNavigation("/login");
    if (!finishNavigation) return;
    void signOutAndClearLocalState()
      .then(finishNavigation)
      .catch(finishNavigation);
  };

  const handleOpenSettings = () => {
    router.push(`${SETTINGS_PATH}?from=${encodeURIComponent(HOME_PATH)}`);
  };

  const hasSession = Boolean(session?.user);
  // Waits for the Lists answer too, so its row enters with the others instead of arriving later.
  const shown = !isPending && hasSession && !listsChecking;
  const redirectToLogin = useEffectEvent(() => {
    if (isAuthNavigationPending()) return;
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation("/login");
  });

  useEffect(() => {
    if (!isPending && !hasSession) {
      redirectToLogin();
    }
  }, [isPending, hasSession]);

  // Keyed on sign-in state, not the user object, so session refetches on focus don't replay the entrance.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || prefersReducedMotion || !shown) return;
    return revealSequence(container, [
      {
        selector: "[data-home-header]",
        offset: { y: -8 },
        duration: 380,
        easing: MOTION_EASING.soft,
      },
      {
        selector: "[data-home-wallpaper]",
        offset: { y: 10 },
        duration: 460,
        delay: 40,
        easing: MOTION_EASING.soft,
      },
      {
        selector: "[data-home-greeting]",
        offset: { y: 8 },
        duration: 400,
        delay: 60,
        easing: MOTION_EASING.soft,
      },
      {
        selector: "[data-home-nav-item]",
        offset: { y: 10 },
        duration: 380,
        delay: 110,
        stagger: 65,
        easing: MOTION_EASING.soft,
      },
      {
        selector: "[data-home-footer]",
        offset: { y: 6 },
        duration: 360,
        delay: 220,
        easing: MOTION_EASING.soft,
      },
    ]);
  }, [shown, prefersReducedMotion]);

  if (!shown || !session?.user) {
    return null;
  }

  const timezone = resolveTimezone(settings?.timezone);
  const firstName = session.user.name?.split(" ")[0] ?? "there";
  const timeOfDay = formatTimeOfDay(now, timezone);
  const dayNumber = formatInUserTimezone(now, timezone, "d");
  const weekdayMonth = formatInUserTimezone(now, timezone, "EEEE, MMMM");
  const fullDate = formatInUserTimezone(now, timezone, "EEEE, MMMM d");
  const shortDate = formatInUserTimezone(now, timezone, "EEE, MMM d");

  const calendarDetail = nextEvent
    ? formatNextEventSummary(nextEvent.event, now, timezone, timeFormat)
    : "Events, schedules & reminders";
  const mailDetail = newest
    ? `${formatAddress(newest.from)} — ${newest.subject || "(No subject)"}`
    : "Inbox, drafts & sent messages";

  const navItems: HomeWorkspaceItem[] = [
    {
      href: CALENDAR_HOME_PATH,
      label: "Calendar",
      detail: calendarDetail,
    },
    {
      href: MAIL_HOME_PATH,
      label: "Mail",
      detail: mailDetail,
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    ...(listsHref
      ? [
          {
            href: listsHref,
            label: "Lists",
            detail: "Dates, films, games & recipes",
          },
        ]
      : []),
  ];

  return (
    <div
      ref={containerRef}
      className="relative flex min-h-svh flex-col overflow-x-clip bg-background text-foreground lg:flex-row"
    >
      {/* Mobile-only borderless starry sky that melts into the bare canvas above the greeting. */}
      <div
        aria-hidden="true"
        data-home-wallpaper
        className="pointer-events-none absolute inset-x-0 top-0 h-[44svh] max-h-[340px] min-h-[240px] overflow-hidden lg:hidden"
      >
        <Image
          src="/assets/wallpaper-meadow.jpg"
          alt=""
          fill
          preload
          unoptimized
          className="object-cover object-[50%_42%]"
        />
        <div data-home-wallpaper-shade className="absolute inset-0 bg-foreground/30 dark:bg-background/30" style={MOBILE_SKY_SCRIM_STYLE} />
      </div>

      {/* Bare canvas column: full width on phones, left half on desktop. */}
      <div className="relative z-10 flex flex-1 flex-col justify-between px-6 pt-safe-top pt-6 pb-8 sm:px-10 lg:w-[49%] lg:flex-none lg:px-12 lg:py-8">
        <header
          data-home-header
          className="flex items-center justify-between"
        >
          <span className="dark inline-flex lg:contents">
            <LogoMark className="size-5" label="Solace" />
          </span>
          <NavUser
            user={{
              name: session.user.name || "Unknown User",
              email: session.user.email || "",
              avatar: resolveAvatarUrl(session.user.image),
            }}
            onLogout={handleSignOut}
            onOpenSettings={handleOpenSettings}
            listsHref={listsHref}
          />
        </header>

        <main className="my-auto flex flex-col pt-[14svh] pb-6 lg:py-8">
          <h1 className="sr-only">
            Good{timeOfDay}, {firstName}
          </h1>
          <div data-home-greeting aria-hidden="true" className="mb-8 lg:hidden">
            <p className="text-xs font-medium text-accent/90">{fullDate}</p>
            <p className="mt-1 text-2xl font-[650] tracking-tight text-foreground">
              Good{timeOfDay}, {firstName}
            </p>
          </div>

          <nav aria-label="Workspaces">
            <ul className="group/nav flex flex-col gap-3 lg:gap-4">
              {navItems.map((item) => (
                <li key={item.href} data-home-nav-item>
                  <Link
                    href={item.href}
                    className="group/item relative flex flex-col rounded-xl py-1.5 outline-none transition-opacity duration-300 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background group-hover/nav:[&:not(:hover):not(:focus-visible)]:opacity-35 group-focus-within/nav:[&:not(:hover):not(:focus-visible)]:opacity-35 motion-reduce:transition-none"
                  >
                    <span className="inline-flex items-baseline">
                      <span className="block text-[2.35rem] leading-[1.04] font-[650] tracking-[-0.044em] text-foreground sm:text-[2.75rem] lg:text-[3.25rem] xl:text-[3.5rem]">
                        {item.label}
                      </span>
                      {item.badge !== undefined ? (
                        <span className="ml-2 -translate-y-3.5 text-sm font-semibold tabular-nums text-accent lg:-translate-y-5 lg:text-lg">
                          <span aria-hidden="true">{item.badge}</span>
                          <span className="sr-only"> ({item.badge} unread)</span>
                        </span>
                      ) : null}
                    </span>

                    <span className="mt-1 truncate text-xs text-muted-foreground opacity-70 transition-opacity duration-300 ease-out group-hover/item:opacity-95 group-focus-visible/item:opacity-95 motion-reduce:transition-none lg:mt-1.5 lg:text-[13px]">
                      {item.detail}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </main>

        <footer
          data-home-footer
          className="hidden items-baseline gap-2 lg:flex"
        >
          <span className="text-sm font-medium text-foreground/90">
            Good{timeOfDay}, {firstName}
          </span>
          <span className="text-sm text-muted-foreground/70">
            · {shortDate}
          </span>
        </footer>
      </div>

      {/* Desktop right wallpaper panel, echoing /login's framed split. */}
      <aside
        aria-hidden="true"
        data-home-wallpaper
        className="hidden lg:block lg:w-[51%] lg:p-4 lg:pl-0"
      >
        <div className="dark relative h-full min-h-[calc(100svh-2rem)] w-full overflow-hidden rounded-[22px]">
          {/* The tall cover crop needs the original high-resolution source, not a variant sized only to the panel's width. */}
          <Image
            src="/assets/wallpaper-meadow.jpg"
            alt=""
            fill
            preload
            unoptimized
            className="object-cover object-[50%_52%]"
          />
          <div data-home-wallpaper-shade className="absolute inset-0 bg-background/30" style={DESKTOP_WALLPAPER_SCRIM_STYLE} />
          <div className="absolute right-7 bottom-6 left-7">
            <div className="text-5xl leading-[0.95] font-[650] tracking-[-0.045em] tabular-nums text-foreground/95">
              {dayNumber}
            </div>
            <div className="mt-1.5 text-sm font-medium text-foreground/75">
              {weekdayMonth}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
