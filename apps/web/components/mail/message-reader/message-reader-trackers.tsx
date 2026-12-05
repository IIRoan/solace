"use client";

import { useState } from "react";
import { ChevronRight, ShieldCheck } from "lucide-react";
import {
  getMailTrackerNotice,
  type EmailTrackerSummary,
} from "@workspace/calendar-core";
import { DropdownPanel } from "@workspace/ui/solace";
import { cn } from "@workspace/ui/lib/utils";

export function MessageReaderTrackerLine({
  trackers,
  isMobile,
}: {
  trackers: EmailTrackerSummary;
  isMobile: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (trackers.count === 0) return null;
  const notice = getMailTrackerNotice(trackers);

  return (
    <div className="flex">
      <DropdownPanel
        open={open}
        onOpenChange={setOpen}
        align="start"
        width={320}
        trigger={
          <button
            type="button"
            className={cn(
              "flex min-h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground",
              isMobile ? "text-xs" : "text-[13px]",
            )}
          >
            <ShieldCheck
              className="size-3 shrink-0"
              strokeWidth={2.25}
              aria-hidden
            />
            <span className="truncate">{notice.label}</span>
            <ChevronRight
              className="size-3 shrink-0"
              strokeWidth={2.25}
              aria-hidden
            />
          </button>
        }
      >
        <p className="px-3 pt-3 pb-2 text-[15px] font-medium text-[var(--text-primary)]">
          {notice.label}
        </p>
        <div className="flex flex-col gap-px border-t border-[var(--border-tertiary)] p-1">
          <ul className="flex flex-col gap-px">
            {trackers.hosts.map((host) => (
              <li
                key={host}
                className="truncate px-2 py-1 text-sm text-[var(--text-primary)]"
              >
                {host}
              </li>
            ))}
          </ul>
          <p className="px-2 pt-1 pb-1.5 text-xs leading-snug text-[var(--text-tertiary)]">
            {notice.detail}
          </p>
        </div>
      </DropdownPanel>
    </div>
  );
}
