"use client";

import { Button } from "@workspace/ui/components/ui/button";

/** Stands in for content that failed to load, so a failure is never read as empty content. */
export function LoadError({
  title,
  detail = "Check your connection and try again.",
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <div role="alert" className="flex flex-col gap-1">
        <p className="text-sm font-medium text-balance text-foreground">{title}</p>
        <p className="text-sm text-pretty text-muted-foreground">{detail}</p>
      </div>
      <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
