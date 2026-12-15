"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { usePrefersReducedMotion } from "@workspace/ui/hooks/use-prefers-reduced-motion";
import { MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

interface TransitionContainerProps {
  children: ReactNode;
  viewKey?: string;
  navigationDepth?: number;
  fill?: boolean;
}

const SLIDE_MS = 240;
const SWAP_MS = 140;
const SLIDE_OFFSET_PX = 24;
const SWAP_OFFSET_PX = 6;

export function TransitionContainer({
  children,
  viewKey,
  navigationDepth = 0,
  fill = false,
}: TransitionContainerProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const contentRef = useRef<HTMLDivElement>(null);
  const previousPageRef = useRef({ viewKey, navigationDepth });

  useLayoutEffect(() => {
    const previousPage = previousPageRef.current;
    previousPageRef.current = { viewKey, navigationDepth };
    const depthChange = navigationDepth - previousPage.navigationDepth;

    if (
      viewKey === previousPage.viewKey ||
      prefersReducedMotion ||
      !contentRef.current
    ) {
      return;
    }

    const animation =
      depthChange !== 0
        ? slideFadeIn(
            contentRef.current,
            { x: Math.sign(depthChange) * SLIDE_OFFSET_PX },
            { duration: SLIDE_MS, easing: MOTION_EASING.soft },
          )
        : slideFadeIn(
            contentRef.current,
            { y: SWAP_OFFSET_PX },
            { duration: SWAP_MS, easing: MOTION_EASING.soft },
          );
    return () => animation?.cancel();
  }, [navigationDepth, prefersReducedMotion, viewKey]);

  return (
    <div className={cn("relative overflow-hidden", fill && "min-h-0 flex-1")}>
      <div ref={contentRef} className={fill ? "h-full min-h-0" : undefined}>
        {children}
      </div>
    </div>
  );
}
