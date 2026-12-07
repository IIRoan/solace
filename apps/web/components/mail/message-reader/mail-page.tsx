import type { CSSProperties, ReactNode } from "react";
import { cn } from "@workspace/ui/lib/utils";
import { READER_BLOCK_CLASS, READER_BLOCK_PADDING_CLASS } from "./constants";

/** A section's own buttons, readable on the page in both themes. */
export const MAIL_PAGE_BUTTON_CLASS =
  "h-10 rounded-[10px] bg-foreground/[0.07] px-4 text-[14.5px] text-foreground hover:bg-foreground/[0.12] pointer-coarse:h-11";

/** The one page a message is on: what Solace knows about it first, then the mail itself. */
export function MailPage({ children }: { children: ReactNode }) {
  return <div className={cn(READER_BLOCK_CLASS, "overflow-hidden")}>{children}</div>;
}

/** A step lighter than the page, with the page's own padding, so both line up without a border. */
export function MailPageSection({
  label,
  leading,
  title,
  details,
  action,
  children,
}: {
  label: string;
  leading: ReactNode;
  title: ReactNode;
  details?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn(READER_BLOCK_PADDING_CLASS, "flex flex-col gap-4 bg-foreground/[0.045]")}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-[min(100%,15rem)] flex-1 items-center gap-4">
          {leading}
          <div className="min-w-0 flex-1 text-[14.5px] leading-normal text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            <p className="text-base leading-snug font-semibold text-foreground">{title}</p>
            {details}
          </div>
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function MailPageTile({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      style={style}
      className={cn(
        "flex size-12 shrink-0 flex-col items-center justify-center rounded-[10px] bg-foreground/[0.07] text-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The day an event is on, in the event's color; a plain calendar without a date. */
export function MailPageDateTile({
  weekday,
  day,
  icon,
  style,
  faded = false,
}: {
  weekday?: string;
  day?: string;
  icon: ReactNode;
  style: CSSProperties;
  faded?: boolean;
}) {
  return (
    <MailPageTile style={faded ? undefined : style} className={faded ? "text-[var(--text-secondary)]" : "event-chip"}>
      {day ? (
        <>
          <span className="text-xs leading-4 font-medium">{weekday}</span>
          <span className="text-base leading-[18px] font-[650] tabular-nums">{day}</span>
        </>
      ) : (
        icon
      )}
    </MailPageTile>
  );
}
