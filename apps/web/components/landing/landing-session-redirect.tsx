"use client";

import { useEffect, useEffectEvent } from "react";
import {
  FORCE_LOADING_DESIGN_PREVIEW,
  PageLoadingOverlay,
} from "@workspace/ui/components/ui/logo-spinner";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { useSession } from "@/lib/auth-client";
import { completeAuthNavigation } from "@/lib/auth-navigation";
import { HOME_PATH } from "@/lib/app-routes";

/** Fallback for sessions without the hint cookie the proxy reads; covers the page only once a session is known. */
export function LandingSessionRedirect() {
  const { data: session, isPending } = useSession();
  const router = useSmoothRouter();
  const hasSession = Boolean(session?.user);

  const redirectToHome = useEffectEvent(() => {
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation(HOME_PATH);
  });

  useEffect(() => {
    if (!isPending && hasSession) {
      redirectToHome();
    }
  }, [isPending, hasSession]);

  if (!FORCE_LOADING_DESIGN_PREVIEW && !hasSession) return null;
  return <PageLoadingOverlay isLoading={true} messageContext="AUTH_FLOW" />;
}
