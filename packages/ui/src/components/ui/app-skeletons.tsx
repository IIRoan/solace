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

export function SettingsDialogSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-6 p-6 animate-fade-in", className)}>
      <div className="flex items-center justify-between pb-4 border-b border-border">
        <Skeleton className="h-6 w-32" variant="shimmer" />
        <Skeleton className="size-6 rounded" variant="shimmer" />
      </div>

      <div className="flex gap-x-4 border-b border-border">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-20 mb-2" variant="shimmer" />
        ))}
      </div>

      <div className="space-y-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="space-y-2"
            style={{ animationDelay: `${i * 0.1}s` }}
          >
            <Skeleton className="h-4 w-32" variant="shimmer" />
            <Skeleton className="h-10 w-full rounded" variant="wave" />
            {i % 3 === 0 && <Skeleton className="h-3 w-48" variant="shimmer" />}
          </div>
        ))}
      </div>

      <div className="flex justify-between pt-4 border-t border-border">
        <Skeleton className="h-10 w-16 rounded" variant="shimmer" />
        <div className="flex gap-2">
          <Skeleton className="h-10 w-16 rounded" variant="shimmer" />
          <Skeleton className="h-10 w-12 rounded" variant="shimmer" />
        </div>
      </div>
    </div>
  );
}

export function EventEditorSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-6 p-6 animate-fade-in", className)}>
      <div className="flex items-center justify-between pb-4 border-b border-border">
        <Skeleton className="h-6 w-28" variant="shimmer" />
        <Skeleton className="size-6 rounded" variant="shimmer" />
      </div>

      <div className="space-y-4">
        <div
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: "0.1s" }}
        >
          <Skeleton className="h-4 w-12" variant="shimmer" />
          <Skeleton className="h-10 w-full rounded" variant="wave" />
        </div>

        <div
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: "0.2s" }}
        >
          <Skeleton className="h-4 w-20" variant="shimmer" />
          <Skeleton className="h-20 w-full rounded" variant="wave" />
        </div>

        <div
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: "0.3s" }}
        >
          <Skeleton className="h-4 w-16" variant="shimmer" />
          <Skeleton className="h-10 w-full rounded" variant="wave" />
        </div>

        <div
          className="grid grid-cols-2 gap-4 animate-slide-in"
          style={{ animationDelay: "0.4s" }}
        >
          <div className="space-y-2">
            <Skeleton className="h-4 w-20" variant="shimmer" />
            <Skeleton className="h-10 w-full rounded" variant="wave" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-20" variant="shimmer" />
            <Skeleton className="h-10 w-full rounded" variant="wave" />
          </div>
        </div>

        <div
          className="grid grid-cols-2 gap-4 animate-slide-in"
          style={{ animationDelay: "0.5s" }}
        >
          <div className="space-y-2">
            <Skeleton className="h-4 w-16" variant="shimmer" />
            <Skeleton className="h-10 w-full rounded" variant="wave" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-16" variant="shimmer" />
            <Skeleton className="h-10 w-full rounded" variant="wave" />
          </div>
        </div>

        <div
          className="flex items-center gap-x-2 animate-slide-in"
          style={{ animationDelay: "0.6s" }}
        >
          <Skeleton className="size-4 rounded" variant="shimmer" />
          <Skeleton className="h-4 w-24" variant="shimmer" />
        </div>

        <div
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: "0.7s" }}
        >
          <Skeleton className="h-4 w-16" variant="shimmer" />
          <Skeleton className="h-10 w-full rounded" variant="wave" />
        </div>

        <div
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: "0.8s" }}
        >
          <Skeleton className="h-4 w-12" variant="shimmer" />
          <div className="flex gap-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton
                key={i}
                className="size-8 rounded-full"
                variant="shimmer"
              />
            ))}
          </div>
        </div>
      </div>

      <div
        className="flex justify-between pt-4 border-t border-border animate-scale-in"
        style={{ animationDelay: "0.9s" }}
      >
        <Skeleton className="h-10 w-16 rounded" variant="shimmer" />
        <div className="flex gap-2">
          <Skeleton className="h-10 w-16 rounded" variant="shimmer" />
          <Skeleton className="h-10 w-12 rounded" variant="shimmer" />
        </div>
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

export function ListSkeleton({
  itemCount = 5,
  className,
}: {
  itemCount?: number;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3 animate-fade-in", className)}>
      {Array.from({ length: itemCount }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-4 p-4 rounded-lg border border-border animate-slide-in"
          style={{ animationDelay: `${i * 0.1}s` }}
        >
          <Skeleton className="size-10 rounded-full" variant="shimmer" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-3/4" variant="wave" />
            <Skeleton className="h-3 w-1/2" variant="wave" />
          </div>
          <Skeleton className="h-6 w-16 rounded" variant="shimmer" />
        </div>
      ))}
    </div>
  );
}

export function FormSkeleton({
  fieldCount = 6,
  className,
}: {
  fieldCount?: number;
  className?: string;
}) {
  return (
    <div className={cn("space-y-4 animate-fade-in", className)}>
      {Array.from({ length: fieldCount }).map((_, i) => (
        <div
          key={i}
          className="space-y-2 animate-slide-in"
          style={{ animationDelay: `${i * 0.1}s` }}
        >
          <Skeleton className="h-4 w-20" variant="shimmer" />
          <Skeleton
            className={`w-full rounded ${i % 3 === 2 ? "h-20" : "h-10"}`}
            variant="wave"
          />
          {i % 4 === 0 && (
            <Skeleton className="h-3 w-48 text-xs" variant="shimmer" />
          )}
        </div>
      ))}

      <div className="flex justify-end gap-2 pt-4 border-t border-border animate-scale-in">
        <Skeleton className="h-10 w-16 rounded" variant="shimmer" />
        <Skeleton className="h-10 w-12 rounded" variant="shimmer" />
      </div>
    </div>
  );
}
