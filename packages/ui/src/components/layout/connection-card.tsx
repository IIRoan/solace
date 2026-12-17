"use client";

import * as React from "react";
import { Check, CloudOff } from "lucide-react";

import { MOTION_EASING, slideFadeIn } from "../../lib/motion";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

export type ConnectionCardStatus =
  | { kind: "down"; label: string; description: string; retryText: string; checking: boolean; retryNow: () => void }
  | { kind: "recovered"; label: string; description: string };

/** The one persistent notice: at the foot of a column while a Solace server cannot be reached, and briefly once it answers again. */
export function ConnectionCard({ status, className }: { status: ConnectionCardStatus | null; className?: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const cardRef = React.useRef<HTMLDivElement>(null);
  const shown = status !== null;
  React.useLayoutEffect(() => {
    const card = cardRef.current;
    if (!shown || !card) return;
    const enter = slideFadeIn(card, { y: 10 }, { duration: 220, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, [shown]);
  if (!status) return null;
  const down = status.kind === "down";
  const Icon = down ? CloudOff : Check;
  return (
    <div ref={cardRef} className={cn("shrink-0 rounded-card bg-foreground py-3 pr-3 pl-4 text-background", className)}>
      <span role="status" className="sr-only">{status.label}</span>
      <div className="flex items-center gap-3">
        <Icon aria-hidden className="size-[18px] shrink-0" />
        <div className="min-w-0 flex-1">
          {down ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="block cursor-pointer rounded-sm text-left text-[14px] leading-5 font-[600]"
            >
              {status.label}
            </button>
          ) : (
            <p className="text-[14px] leading-5 font-[600]">{status.label}</p>
          )}
          <p className="text-[12.5px] leading-[18px] text-background/75 tabular-nums">
            {down ? status.retryText : status.description}
          </p>
        </div>
        {down ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={status.checking}
            onClick={status.retryNow}
            className="rounded-[10px] bg-background/15 text-background hover:bg-background/25 hover:text-background dark:hover:bg-background/25"
          >
            Try now
          </Button>
        ) : null}
      </div>
      {down && expanded ? (
        <p className="mt-2 pr-1 pl-[30px] text-[12.5px] leading-[18px] text-background/75">{status.description}</p>
      ) : null}
    </div>
  );
}
