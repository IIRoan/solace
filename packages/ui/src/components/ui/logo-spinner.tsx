"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loopMotion } from "../../lib/motion";
import { cn } from "@workspace/ui/lib/utils";
import { LogoMark } from "../layout/logo-mark";
import { useCyclingMessage } from "../../hooks/use-cycling-message";
import { usePrefersReducedMotion } from "../../hooks/use-prefers-reduced-motion";
import type { COMBINED_MESSAGES } from "../../constants/loading-messages";
import { LOADING_SPLIT_INK_DURATION_MS } from "@workspace/calendar-core";

export const FORCE_LOADING_DESIGN_PREVIEW = false;

const LOADING_NOW_TICK_MS = 60_000;
const loadingWeekdayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
});
const loadingMonthFormatter = new Intl.DateTimeFormat(undefined, {
  month: "long",
});

const loadingNowListeners = new Set<() => void>();
let loadingNowClient: Date | null = null;
let loadingNowIntervalId: number | null = null;

function subscribeLoadingNow(onStoreChange: () => void) {
  loadingNowListeners.add(onStoreChange);
  loadingNowClient ??= new Date();
  if (loadingNowIntervalId === null && typeof window !== "undefined") {
    loadingNowIntervalId = window.setInterval(() => {
      loadingNowClient = new Date();
      loadingNowListeners.forEach((listener) => listener());
    }, LOADING_NOW_TICK_MS);
  }
  return () => {
    loadingNowListeners.delete(onStoreChange);
    if (loadingNowListeners.size === 0) {
      if (loadingNowIntervalId !== null) {
        window.clearInterval(loadingNowIntervalId);
        loadingNowIntervalId = null;
      }
      loadingNowClient = null;
    }
  };
}

function getLoadingNowClient(): Date {
  loadingNowClient ??= new Date();
  return loadingNowClient;
}

function getLoadingNowServer(): null {
  return null;
}

function useLoadingNow(): Date | null {
  return useSyncExternalStore(
    subscribeLoadingNow,
    getLoadingNowClient,
    getLoadingNowServer,
  );
}

function getLoadingDateParts(now: Date | null) {
  if (!now) {
    return {
      dayName: "",
      dayNum: "",
      monthName: "",
      year: "",
    };
  }

  return {
    dayName: loadingWeekdayFormatter.format(now),
    dayNum: now.getDate().toString().padStart(2, "0"),
    monthName: loadingMonthFormatter.format(now),
    year: now.getFullYear().toString(),
  };
}

const LOGO_SPINNER_SIZE_CLASSES = {
  sm: "h-8 w-8",
  md: "h-12 w-12",
  lg: "h-16 w-16",
  xl: "h-20 w-20",
} as const;

const LOGO_SPINNER_SHELL_CLASSES = {
  sm: "h-12 w-12 rounded-xl",
  md: "h-16 w-16 rounded-2xl",
  lg: "h-20 w-20 rounded-[1.4rem]",
  xl: "h-24 w-24 rounded-[1.75rem]",
} as const;

const INLINE_LOGO_SPINNER_SIZE_CLASSES = {
  sm: "h-4 w-4",
  md: "h-6 w-6",
} as const;

const LOGO_PULSE: Keyframe[] = [
  { opacity: 1, transform: "scale(1)" },
  { opacity: 0.58, transform: "scale(1.04)" },
];

const LOADING_SWEEP: Keyframe[] = [
  { transform: "translateX(-100%)" },
  { transform: "translateX(420%)" },
];

function easeInOutQuad(progress: number): number {
  return progress < 0.5
    ? 2 * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 2) / 2;
}

const SPLIT_INK_SWEEP: Keyframe[] = Array.from({ length: 17 }, (_, index) => {
  const progress = index / 16;
  const center = -18 + easeInOutQuad(progress) * 136;
  const left = Math.max(0, Math.min(100, center - 16));
  const right = Math.max(0, Math.min(100, 100 - (center + 16)));
  return {
    offset: progress,
    clipPath: `inset(0% ${right.toFixed(1)}% 0% ${left.toFixed(1)}%)`,
  };
});

function useLogoPulse() {
  const logoRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const logoNode = logoRef.current;
    if (!logoNode || prefersReducedMotion) return;
    const pulse = loopMotion(logoNode, LOGO_PULSE, { duration: 1200, alternate: true });
    return () => pulse?.cancel();
  }, [prefersReducedMotion]);

  return logoRef;
}

interface LogoSpinnerProps {
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  showText?: boolean;
  text?: string;
  messageContext?: keyof typeof COMBINED_MESSAGES;
  enableCycling?: boolean;
}

export function LogoSpinner({
  size = "md",
  className,
  showText = true,
  text,
  messageContext = "PAGE_LOAD",
  enableCycling = true,
}: LogoSpinnerProps) {
  const logoRef = useLogoPulse();

  const { message, isTransitioning } = useCyclingMessage({
    context: messageContext,
    enabled: enableCycling && !text && showText,
  });

  const displayText = text || message;

  return (
    <div className={cn("flex flex-col items-center gap-3", className)}>
      <div
        className={cn(
          "relative flex items-center justify-center overflow-hidden rounded-[1.4rem] border border-border/80 bg-card shadow-sm",
          LOGO_SPINNER_SHELL_CLASSES[size],
        )}
      >
        <div className="absolute inset-[8px] rounded-[inherit] border border-border/50" />
        <div ref={logoRef} className="relative">
          <LogoMark className={cn("relative", LOGO_SPINNER_SIZE_CLASSES[size])} />
        </div>
      </div>

      {showText && (
        <p
          className={cn(
            "text-xs font-medium uppercase tracking-widest text-muted-foreground transition-opacity duration-300",
            isTransitioning && enableCycling && !text
              ? "opacity-50"
              : "opacity-100",
          )}
        >
          {displayText}
        </p>
      )}
    </div>
  );
}

interface LoadingBoardProps {
  message?: string;
  messageContext?: keyof typeof COMBINED_MESSAGES;
  enableCycling?: boolean;
}

function LoadingBoard({
  message,
  messageContext = "PAGE_LOAD",
  enableCycling = true,
}: LoadingBoardProps) {
  const sweepRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLSpanElement>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const now = useLoadingNow();
  const { message: cyclingMessage, isTransitioning } = useCyclingMessage({
    context: messageContext,
    enabled: enableCycling && !message,
  });

  const displayText = message || cyclingMessage;
  const { dayName, dayNum, monthName, year } = getLoadingDateParts(now);

  useEffect(() => {
    if (prefersReducedMotion) return;
    const animations = [
      sweepRef.current
        ? loopMotion(sweepRef.current, LOADING_SWEEP, {
            duration: LOADING_SPLIT_INK_DURATION_MS,
          })
        : null,
      inkRef.current
        ? loopMotion(inkRef.current, SPLIT_INK_SWEEP, {
            duration: LOADING_SPLIT_INK_DURATION_MS,
            easing: "linear",
          })
        : null,
    ];
    return () => {
      for (const animation of animations) animation?.cancel();
    };
  }, [prefersReducedMotion]);

  return (
    <div
      aria-hidden="true"
      className="relative flex h-full flex-col justify-between overflow-hidden p-8 sm:p-14"
    >
      <div className="relative flex items-center justify-between gap-4">
        <div className="flex shrink-0 items-center gap-2">
          <LogoMark className="size-5" />
          <span className="text-sm font-semibold uppercase tracking-[0.24em] text-muted-foreground/60">
            Solace
          </span>
        </div>
        <span
          className="min-w-0 text-right text-sm font-semibold uppercase tracking-[0.22em] text-muted-foreground/60"
          suppressHydrationWarning
        >
          {dayName}
        </span>
      </div>

      <div className="relative flex items-center justify-center select-none text-center leading-none">
        <div className="relative inline-block tabular-nums">
          <span
            className="block font-bold tracking-[-0.06em] text-foreground/[0.065]"
            suppressHydrationWarning
            style={{ fontSize: "clamp(140px, 38vw, 340px)", lineHeight: 0.92 }}
          >
            {dayNum}
          </span>
          <span
            ref={inkRef}
            data-split-ink-highlight="true"
            className="pointer-events-none absolute inset-0 block font-bold tracking-[-0.06em] text-foreground/[0.135]"
            suppressHydrationWarning
            style={{
              fontSize: "clamp(140px, 38vw, 340px)",
              lineHeight: 0.92,
              clipPath: prefersReducedMotion
                ? "inset(0% 34% 0% 34%)"
                : "inset(0% 100% 0% 0%)",
            }}
          >
            {dayNum}
          </span>
        </div>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5">
          <span
            className="text-[clamp(24px,4vw,50px)] font-semibold tracking-[-0.035em] text-foreground"
            suppressHydrationWarning
          >
            {monthName}
          </span>
          <span
            className="text-[15px] font-medium tabular-nums text-muted-foreground/65"
            suppressHydrationWarning
          >
            {year}
          </span>
        </div>
      </div>

      <div className="relative">
        <p
          className={cn(
            "mb-3 text-sm font-medium uppercase tracking-[0.16em] text-muted-foreground/70 transition-opacity duration-300",
            isTransitioning && enableCycling && !message
              ? "opacity-20"
              : "opacity-100",
          )}
        >
          {displayText}
        </p>
        <div className="relative h-px w-full overflow-hidden bg-border/60">
          <div
            ref={sweepRef}
            className="absolute inset-y-0 left-0 w-[24%] bg-accent/75"
            style={
              prefersReducedMotion
                ? { transform: "translateX(158%)" }
                : undefined
            }
          />
        </div>
      </div>
    </div>
  );
}

interface PageLoadingOverlayProps {
  isLoading?: boolean;
  message?: string;
  messageContext?: keyof typeof COMBINED_MESSAGES;
  className?: string;
  enableCycling?: boolean;
  fadeDurationMs?: number;
  /** Render above other overlays (z-[10000] vs z-[9999]) */
  priority?: boolean;
}

function FadeUnmountTimer({
  durationMs,
  onComplete,
}: {
  durationMs: number;
  onComplete: () => void;
}) {
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      onComplete();
    }, durationMs);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [durationMs, onComplete]);

  return null;
}

export function PageLoadingOverlay({
  isLoading = true,
  message,
  messageContext = "PAGE_LOAD",
  className,
  enableCycling = true,
  fadeDurationMs = 300,
  priority = false,
}: PageLoadingOverlayProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const canFade = !prefersReducedMotion && fadeDurationMs > 0;
  const [mounted, setMounted] = useState(false);
  const unmountOverlay = useCallback(() => {
    setMounted(false);
  }, []);

  if (isLoading) {
    if (!mounted) {
      setMounted(true);
    }
  } else if (!canFade && mounted) {
    setMounted(false);
  }

  const visible = isLoading || mounted;
  const isFadingOut = visible && canFade && !isLoading;

  if (!visible) return null;

  const shouldAnimateOpacity = !prefersReducedMotion && fadeDurationMs > 0;

  return (
    <div
      role="status"
      data-motion-skip="true"
      data-page-loading-overlay="true"
      className={cn(
        "fixed inset-0 bg-background",
        priority ? "z-[10000]" : "z-[9999]",
        className,
      )}
      style={
        shouldAnimateOpacity
          ? {
              opacity: isLoading ? 1 : 0,
              pointerEvents: isLoading ? "auto" : "none",
              transition: `opacity ${fadeDurationMs}ms ease`,
              willChange: "opacity",
            }
          : isLoading
            ? undefined
            : { pointerEvents: "none" }
      }
    >
      {isFadingOut ? (
        <FadeUnmountTimer
          durationMs={fadeDurationMs}
          onComplete={unmountOverlay}
        />
      ) : null}
      <span className="sr-only">{message ?? "Loading…"}</span>
      <LoadingBoard
        message={message}
        messageContext={messageContext}
        enableCycling={enableCycling}
      />
    </div>
  );
}

interface InlineLogoSpinnerProps {
  className?: string;
  size?: "sm" | "md";
  text?: string;
  messageContext?: keyof typeof COMBINED_MESSAGES;
  enableCycling?: boolean;
  showText?: boolean;
}

export function InlineLogoSpinner({
  className,
  size = "sm",
  text,
  messageContext = "PAGE_LOAD",
  enableCycling = false,
  showText = true,
}: InlineLogoSpinnerProps) {
  const logoRef = useLogoPulse();

  const { message, isTransitioning } = useCyclingMessage({
    context: messageContext,
    enabled: enableCycling && !text,
    cycleInterval: 3000,
  });

  const displayText = text || message;

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div ref={logoRef}>
        <LogoMark className={INLINE_LOGO_SPINNER_SIZE_CLASSES[size]} />
      </div>
      {showText ? (
        <span
          className={cn(
            "text-sm text-muted-foreground transition-opacity duration-300",
            isTransitioning && enableCycling && !text
              ? "opacity-50"
              : "opacity-100",
          )}
        >
          {displayText}
        </span>
      ) : null}
    </div>
  );
}
