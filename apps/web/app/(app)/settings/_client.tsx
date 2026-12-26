"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { PageLoadingOverlay } from "@workspace/ui/components/ui";
import { CalendarDataProvider } from "@/components/calendar-data-provider";
import { CalendarProviderWrapper } from "@/components/calendar-provider-wrapper";
import { UnifiedSettingsWorkspace } from "@/components/settings/unified-settings-workspace";
import { resolveInitialSettingsSection } from "@/components/settings/unified-settings-nav";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { CALENDAR_HOME_PATH, LOGIN_PATH } from "@/lib/app-routes";
import { resolveAuthRedirectTarget } from "@/lib/api-url";
import { useSession } from "@/lib/auth-client";
import {
  completeAuthNavigation,
  isAuthNavigationPending,
} from "@/lib/auth-navigation";

export function SettingsPageClient() {
  const { data: session, isPending } = useSession();
  const router = useSmoothRouter();
  const searchParams = useSearchParams();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const hasSession = Boolean(session?.user);
  const redirectToLogin = useEffectEvent(() => {
    if (isAuthNavigationPending()) return;
    const next = `${window.location.pathname}${window.location.search}`;
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation(`${LOGIN_PATH}?next=${encodeURIComponent(next)}`);
  });

  useEffect(() => {
    if (!isPending && !hasSession) {
      redirectToLogin();
    }
  }, [isPending, hasSession]);

  if (!mounted || isPending || !hasSession) {
    return (
      <PageLoadingOverlay
        isLoading
        messageContext="SETTINGS_LOAD"
        enableCycling
        priority
      />
    );
  }

  const initialSection = resolveInitialSettingsSection(
    searchParams.get("section"),
  );
  const backHref = resolveAuthRedirectTarget(
    searchParams.get("from") ?? CALENDAR_HOME_PATH,
  ).href;

  return (
    <CalendarDataProvider>
      <CalendarProviderWrapper>
        <UnifiedSettingsWorkspace
          initialSection={initialSection}
          backHref={backHref}
        />
      </CalendarProviderWrapper>
    </CalendarDataProvider>
  );
}
