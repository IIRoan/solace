"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Wallpaper } from "@/components/wallpaper";
import Link from "next/link";
import { afterPaint } from "@workspace/calendar-core/after-paint";
import { toast } from "@workspace/ui/lib/toast";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { takeDepartureNotice } from "@/lib/departure-notice";
import { LandingNavbar } from "@/components/landing/landing-navbar";
import { LandingSignInButton } from "@/components/landing/landing-sign-in-button";
import { WarpCta } from "@/components/landing/warp-cta";

/** Reserves the preview's rendered height so loading it never shifts the page. */
function AppPreviewPlaceholder() {
  return <div aria-hidden className="h-126 sm:h-113 md:h-102.5" />;
}

/** Built from the device's clock and time zone, so it renders only in the browser. */
const AppPreview = dynamic(
  () => import("@/components/landing/app-preview").then((m) => m.AppPreview),
  { ssr: false, loading: AppPreviewPlaceholder },
);

const LandingSessionRedirect = dynamic(
  () =>
    import("@/components/landing/landing-session-redirect").then(
      (m) => m.LandingSessionRedirect,
    ),
  { ssr: false },
);

const PILLARS = [
  {
    id: "calendar",
    title: "Calendar",
    body: "Shared calendars, recurring events, and reminders. Your event titles, notes, and locations are encrypted on your device.",
  },
  {
    id: "mail",
    title: "Mail",
    body: "A private inbox for everyday conversations. Your own mailbox, encrypted at rest, without ads or profiling.",
  },
] as const;

export function HomePageClient() {
  const router = useSmoothRouter();
  const [isLeaving, setIsLeaving] = useState(false);

  useEffect(
    () =>
      // The toaster mounts after this page, so a toast sent right away would reach nobody.
      afterPaint(() => {
        const notice = takeDepartureNotice();
        if (notice) toast(notice, { duration: 8000, closeButton: true });
      }),
    [],
  );

  const handleSignIn = () => {
    setIsLeaving(true);
    router.push("/login", undefined, {
      messageContext: "AUTH_FLOW",
      minimumVisibleMs: 120,
    });
  };

  return (
    // The page scroller keeps focus and #calendar/#mail clear of the 5.75rem sticky header, only while this page is mounted.
    <section className="relative isolate flex min-h-dvh flex-col overflow-clip bg-background [html:has(&)]:scroll-pbs-28">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md"
      >
        Skip to content
      </a>
      <LandingNavbar onSignIn={handleSignIn} isLeaving={isLeaving} />

      <main
        id="main-content"
        className="relative z-10 flex w-full flex-1 flex-col pb-12"
      >
        <div className="mx-auto grid w-full max-w-6xl gap-6 px-6 pt-8 pb-12 sm:px-8 sm:pt-12 sm:pb-14 lg:grid-cols-[1.6fr_1fr] lg:items-end lg:gap-16 lg:px-10 lg:pt-14 lg:pb-16">
          <h1 className="max-w-3xl text-[clamp(2.5rem,5.4vw,5rem)] leading-[1.02] font-semibold tracking-[-0.045em] text-balance text-foreground">
            Calendar and mail, without the noise.
          </h1>
          <div className="flex min-w-0 flex-col items-start gap-6">
            <p className="max-w-sm text-base leading-7 text-pretty text-muted-foreground">
              A calm calendar and a private inbox. Make plans, share your
              schedule, and keep your mail to yourself.
            </p>
            <LandingSignInButton onSignIn={handleSignIn} isLeaving={isLeaving} />
          </div>
        </div>

        <div className="mx-auto w-full max-w-6xl px-6 sm:px-8 lg:px-10">
          <div className="relative aspect-[4/5] overflow-hidden rounded-2xl sm:aspect-[4/3] lg:aspect-video">
            <Wallpaper name="landing" layout="landing" />
          </div>
          <div className="relative mx-auto -mt-16 sm:-mt-[22%] sm:w-[92%] lg:-mt-[17%]">
            <AppPreview />
          </div>
        </div>

        <ul className="mx-auto grid w-full max-w-6xl gap-8 px-6 pt-10 sm:grid-cols-2 sm:gap-16 sm:px-8 lg:gap-28 lg:px-10 lg:pt-12">
          {PILLARS.map((pillar) => (
            <li key={pillar.title} id={pillar.id} className="min-w-0">
              <h2 className="text-lg font-semibold tracking-tight text-foreground">
                {pillar.title}
              </h2>
              <p className="mt-3 max-w-md text-sm leading-6 text-pretty text-muted-foreground">
                {pillar.body}
              </p>
            </li>
          ))}
        </ul>

        <div className="mx-auto w-full max-w-6xl px-6 pt-16 sm:px-8 lg:px-10 lg:pt-20">
          <WarpCta onAction={handleSignIn} isLeaving={isLeaving} />
        </div>
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-6xl flex-col items-start gap-1 px-6 py-6 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-8 lg:px-10">
        <p>Solace. Calendar and mail, kept private.</p>
        <Link
          href="/privacy"
          className="inline-flex min-h-11 cursor-pointer items-center rounded-md font-medium outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring lg:min-h-0"
        >
          Privacy commitments
        </Link>
      </footer>
      <LandingSessionRedirect />
    </section>
  );
}
