"use client";

import {
  Suspense,
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { afterPaint } from "@workspace/calendar-core/after-paint";
import { PageLoadingOverlay } from "@workspace/ui/components/ui/logo-spinner";

type RouteLoadingMessageContext = NonNullable<
  ComponentProps<typeof PageLoadingOverlay>["messageContext"]
>;

export interface RouteTransitionOptions {
  messageContext?: RouteLoadingMessageContext;
  minimumVisibleMs?: number;
  onlyIfInactive?: boolean;
}

interface RouteTransitionContextValue {
  isRouteTransitionActive: boolean;
  startRouteTransition: (options?: RouteTransitionOptions) => void;
  finishRouteTransition: () => void;
}

interface OverlayState {
  mounted: boolean;
  active: boolean;
  messageContext: RouteLoadingMessageContext;
  startedAt: number;
  minimumVisibleMs: number;
}

type OverlayTimerRefs = {
  hideTimerRef: { current: number | null };
  unmountTimerRef: { current: number | null };
};

const DEFAULT_MESSAGE_CONTEXT: RouteLoadingMessageContext = "PAGE_LOAD";
const DEFAULT_MINIMUM_VISIBLE_MS = 140;
const ROUTE_OVERLAY_FADE_MS = 180;
const OVERLAY_EXIT_MS = ROUTE_OVERLAY_FADE_MS;
const PASSKEY_BRIDGE_ROUTE = "/passkey/native";

const RouteTransitionContext = createContext<
  RouteTransitionContextValue | undefined
>(undefined);

function isPasskeyBridgeRoute(routeKey: string | null) {
  return (
    routeKey === PASSKEY_BRIDGE_ROUTE ||
    routeKey?.startsWith(`${PASSKEY_BRIDGE_ROUTE}?`)
  );
}

function windowRouteKey(): string {
  return window.location.search
    ? `${window.location.pathname}${window.location.search}`
    : window.location.pathname;
}

/** A client navigation drops focus to <body> with its unmounted trigger, so keyboard users land on the new view instead of the page top. */
function focusRouteView() {
  if (document.activeElement && document.activeElement !== document.body) return;
  const view =
    document.querySelector<HTMLElement>("main") ??
    document.querySelector<HTMLElement>("h1");
  if (!view) return;
  if (!view.hasAttribute("tabindex")) {
    view.setAttribute("tabindex", "-1");
    view.addEventListener("blur", () => view.removeAttribute("tabindex"), {
      once: true,
    });
  }
  view.focus({ preventScroll: true });
}

function clearOverlayTimers(refs: OverlayTimerRefs) {
  if (refs.hideTimerRef.current !== null) {
    window.clearTimeout(refs.hideTimerRef.current);
    refs.hideTimerRef.current = null;
  }
  if (refs.unmountTimerRef.current !== null) {
    window.clearTimeout(refs.unmountTimerRef.current);
    refs.unmountTimerRef.current = null;
  }
}

function RouteTransitionRouteTracker({
  overlayState,
}: {
  overlayState: OverlayState;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const path = pathname ?? "";
  const search = searchParams.toString();
  const routeKey = search ? `${path}?${search}` : path;
  const isPasskeyBridge = isPasskeyBridgeRoute(routeKey);
  const { startRouteTransition, finishRouteTransition } = useRouteTransition();
  const startRouteTransitionEvent = useEffectEvent(startRouteTransition);
  const finishRouteTransitionEvent = useEffectEvent(finishRouteTransition);
  const currentRouteKeyRef = useRef<string | null>(null);
  const previousRouteKeyRef = useRef<string | null>(null);
  const didHydrateRef = useRef(false);
  const previousPathRef = useRef(path);

  useEffect(() => {
    currentRouteKeyRef.current = routeKey;
  }, [routeKey]);

  // Pathname only: mail and calendar rewrite the query string on every selection.
  useEffect(() => {
    if (previousPathRef.current === path) return;
    previousPathRef.current = path;
    return afterPaint(focusRouteView);
  }, [path]);

  useEffect(() => {
    if (!didHydrateRef.current) {
      didHydrateRef.current = true;
      previousRouteKeyRef.current = routeKey;
      return;
    }

    const previousRouteKey = previousRouteKeyRef.current;
    previousRouteKeyRef.current = routeKey;

    if (!overlayState.mounted || previousRouteKey === routeKey) {
      return;
    }

    return afterPaint(() => finishRouteTransitionEvent());
  }, [overlayState.mounted, routeKey]);

  useEffect(() => {
    if (isPasskeyBridge) {
      return;
    }

    const handleDocumentClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) {
        return;
      }

      if (anchor.target && anchor.target !== "_self" && anchor.target !== "") {
        return;
      }

      if (
        anchor.hasAttribute("download") ||
        anchor.getAttribute("rel")?.includes("external") ||
        anchor.dataset.noRouteTransition === "true"
      ) {
        return;
      }

      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) {
        return;
      }

      let nextUrl: URL;

      try {
        nextUrl = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }

      if (nextUrl.origin !== window.location.origin) {
        return;
      }

      const currentRouteKey = currentRouteKeyRef.current ?? windowRouteKey();
      const nextRouteKey = nextUrl.search
        ? `${nextUrl.pathname}${nextUrl.search}`
        : nextUrl.pathname;

      if (nextRouteKey === currentRouteKey) {
        return;
      }

      startRouteTransitionEvent({ onlyIfInactive: true });
    };

    const handlePopState = () => {
      const currentRouteKey = currentRouteKeyRef.current ?? windowRouteKey();
      const nextRouteKey = windowRouteKey();

      if (nextRouteKey === currentRouteKey) {
        return;
      }

      startRouteTransitionEvent({ onlyIfInactive: true });
    };

    document.addEventListener("click", handleDocumentClick, true);
    window.addEventListener("popstate", handlePopState);

    return () => {
      document.removeEventListener("click", handleDocumentClick, true);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [isPasskeyBridge]);

  if (!overlayState.mounted || isPasskeyBridge) {
    return null;
  }

  return (
    <PageLoadingOverlay
      isLoading={overlayState.active}
      messageContext={overlayState.messageContext}
      enableCycling={true}
      fadeDurationMs={ROUTE_OVERLAY_FADE_MS}
      priority
    />
  );
}

export function RouteTransitionProvider({ children }: { children: ReactNode }) {
  const hideTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const [overlayState, setOverlayState] = useState<OverlayState>({
    mounted: false,
    active: false,
    messageContext: DEFAULT_MESSAGE_CONTEXT,
    startedAt: 0,
    minimumVisibleMs: DEFAULT_MINIMUM_VISIBLE_MS,
  });

  function startRouteTransition(options: RouteTransitionOptions = {}) {
    clearOverlayTimers({
      hideTimerRef,
      unmountTimerRef,
    });
    const startedAt = Date.now();

    setOverlayState((previous) => {
      if (options.onlyIfInactive && previous.mounted && previous.active) {
        return previous;
      }

      return {
        mounted: true,
        active: true,
        messageContext:
          options.messageContext ??
          (previous.active
            ? previous.messageContext
            : DEFAULT_MESSAGE_CONTEXT),
        startedAt,
        minimumVisibleMs:
          options.minimumVisibleMs ?? DEFAULT_MINIMUM_VISIBLE_MS,
      };
    });
  }

  function finishRouteTransition() {
    clearOverlayTimers({
      hideTimerRef,
      unmountTimerRef,
    });

    if (!overlayState.mounted) {
      return;
    }

    const remainingMs = Math.max(
      overlayState.minimumVisibleMs - (Date.now() - overlayState.startedAt),
      0,
    );

    if (remainingMs > 0) {
      hideTimerRef.current = window.setTimeout(() => {
        setOverlayState((current) =>
          current.active ? { ...current, active: false } : current,
        );
      }, remainingMs);
      return;
    }

    setOverlayState((current) =>
      current.active ? { ...current, active: false } : current,
    );
  }

  useEffect(() => {
    if (!overlayState.mounted || overlayState.active) {
      return;
    }

    unmountTimerRef.current = window.setTimeout(() => {
      setOverlayState((current) =>
        current.active ? current : { ...current, mounted: false },
      );
    }, OVERLAY_EXIT_MS);

    return () => {
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }
    };
  }, [overlayState.active, overlayState.mounted]);

  useEffect(() => {
    return () => {
      clearOverlayTimers({
        hideTimerRef,
        unmountTimerRef,
      });
    };
  }, [hideTimerRef, unmountTimerRef]);

  const contextValue: RouteTransitionContextValue = {
    isRouteTransitionActive: overlayState.mounted,
    startRouteTransition,
    finishRouteTransition,
  };

  return (
    <RouteTransitionContext.Provider value={contextValue}>
      <Suspense fallback={null}>
        <RouteTransitionRouteTracker overlayState={overlayState} />
      </Suspense>
      {children}
    </RouteTransitionContext.Provider>
  );
}

export function useRouteTransition() {
  const context = use(RouteTransitionContext);

  if (!context) {
    throw new Error(
      "useRouteTransition must be used within a RouteTransitionProvider",
    );
  }

  return context;
}
