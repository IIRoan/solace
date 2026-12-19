import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { cn } from "@workspace/ui/lib/utils";

/** What waits in the other app, at the foot of the column; opening it switches apps. */
export function NextCard({
  href,
  label,
  leading,
  title,
  detail,
  className,
}: {
  href: string;
  /** Says what the card is, since its content is only a name and a time. */
  label: string;
  leading: React.ReactNode;
  title: string;
  detail: React.ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "flex h-20 shrink-0 items-center gap-3.5 rounded-card bg-card px-4 transition-colors duration-150 hover:bg-hover max-md:rounded-3xl",
        className,
      )}
    >
      <span className="sr-only">{label}: </span>
      {leading}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15px] leading-5 font-[550] text-foreground">{title}</span>
        <span className="truncate text-[13.5px] leading-[18px] text-muted-foreground tabular-nums">{detail}</span>
      </span>
      <ChevronRight aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
    </Link>
  );
}
