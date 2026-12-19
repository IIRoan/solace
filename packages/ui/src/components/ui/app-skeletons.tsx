"use client";

import { cn } from "@workspace/ui/lib/utils";
import { Skeleton } from "./skeleton";

export function DashboardSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("flex h-dvh gap-4 bg-background p-3.5 max-md:p-0", className)}>
      <div className="flex w-[clamp(280px,24vw,362px)] shrink-0 animate-fade-in flex-col px-3.5 max-md:hidden">
        <div className="flex h-[74px] items-center gap-3">
          <Skeleton className="h-8 w-44 rounded-lg" variant="shimmer" />
          <div className="flex-1" />
          <Skeleton className="size-10 rounded-xl" variant="shimmer" />
        </div>
        <Skeleton className="mt-2 h-64 w-full rounded-2xl" variant="wave" />
        <div className="mt-6 grid gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-xl" variant="wave" />
          ))}
        </div>
        <div className="flex-1" />
        <Skeleton className="h-[76px] w-full rounded-card" variant="shimmer" />
      </div>

      <div className="flex min-w-0 flex-1 animate-fade-in flex-col gap-4 rounded-sheet bg-card p-5 max-md:rounded-none">
        <div className="flex items-center justify-between">
          <Skeleton className="h-7 w-48" variant="shimmer" />
          <Skeleton className="h-9 w-40 rounded-[10px]" variant="shimmer" />
        </div>
        <Skeleton className="min-h-0 w-full flex-1 rounded-2xl" variant="wave" />
      </div>
    </div>
  );
}

export function MobileCalendarSkeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex h-dvh animate-fade-in flex-col bg-background pt-[env(safe-area-inset-top)]",
        className,
      )}
    >
      <div className="flex h-[60px] items-center gap-2 px-4">
        <Skeleton className="h-8 w-52 rounded-lg" variant="shimmer" />
        <div className="flex-1" />
        <Skeleton className="size-11 rounded-[15px]" variant="shimmer" />
      </div>
      <div className="flex h-12 items-center justify-between px-4">
        <Skeleton className="h-6 w-32" variant="shimmer" />
        <Skeleton className="h-[34px] w-20 rounded-xl" variant="shimmer" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 rounded-t-sheet bg-card p-3.5">
        <Skeleton className="min-h-0 w-full flex-1 rounded-2xl" variant="wave" />
        <Skeleton className="h-[76px] w-full rounded-card" variant="shimmer" />
      </div>
    </div>
  );
}
