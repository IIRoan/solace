"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { MOTION_EASING, loopMotion, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

/** A thin line running along the top of the sheet while the open mail loads; quick loads end before it shows. */
export function ReaderProgressLine() {
  const rootRef = useRef<HTMLDivElement>(null);
  const segmentRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const segment = segmentRef.current;
    if (!root || !segment) return;
    const enter = slideFadeIn(root, null, { duration: 150, delay: 120, easing: MOTION_EASING.soft });
    const run = loopMotion(segment, [{ transform: "translateX(-100%)" }, { transform: "translateX(300%)" }], {
      duration: 1100,
    });
    return () => {
      enter?.cancel();
      run?.cancel();
    };
  }, []);
  return (
    <div ref={rootRef} aria-hidden className="pointer-events-none absolute inset-x-6 top-0 z-10 h-0.5 overflow-hidden rounded-b-full">
      <span ref={segmentRef} className="absolute inset-y-0 left-0 w-1/3 rounded-full bg-accent" />
    </div>
  );
}

/** Stand-in shapes for content on its way, breathing slowly; still when motion is reduced. */
export function ReaderSkeleton({ className, children }: { className?: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const pulse = loopMotion(root, [{ opacity: 1 }, { opacity: 0.5 }], { duration: 900, alternate: true });
    return () => pulse?.cancel();
  }, []);
  return (
    <div ref={rootRef} aria-hidden className={className}>
      {children}
    </div>
  );
}

/** One bar of a skeleton, as wide as the text it stands for. */
export function SkeletonBar({ width, className }: { width: string; className?: string }) {
  return <span className={cn("block h-3 rounded-md bg-foreground/[0.08]", className)} style={{ width }} />;
}
