import type { ComponentPropsWithoutRef, ReactNode } from "react";
import type { EventReminderMailView } from "@workspace/calendar-core";
import Image from "next/image";
import Link from "next/link";
import { cn } from "@workspace/ui/lib/utils";
import { READER_BLOCK_PADDING_CLASS } from "./message-reader/constants";

type EventReminderBodyShellProps = {
  isDark?: boolean;
  className?: string;
  children: ReactNode;
} & ComponentPropsWithoutRef<"div">;

function EventReminderBodyShell({
  isDark = false,
  className,
  children,
  ...props
}: EventReminderBodyShellProps) {
  return (
    <div
      {...props}
      className={cn(
        READER_BLOCK_PADDING_CLASS,
        isDark ? "[color-scheme:dark]" : "[color-scheme:light]",
        className,
      )}
    >
      {children}
    </div>
  );
}

type EventReminderMessageBodyProps = {
  reminder: EventReminderMailView;
  className?: string;
  isDark?: boolean;
};

export function EventReminderMessageBody({
  reminder,
  className,
  isDark = false,
}: EventReminderMessageBodyProps) {
  const eventUrl = `/calendar?eventId=${encodeURIComponent(reminder.eventId)}`;

  return (
    <EventReminderBodyShell
      isDark={isDark}
      className={className}
    >
      <Link
        href="/calendar"
        className="mb-7 inline-block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Image
          src="/favicon-192x192.png"
          alt="Solace"
          width={36}
          height={36}
          className="block size-9"
          unoptimized
        />
      </Link>

      <h1
        className={cn(
          "m-0 text-[22px] font-bold leading-[130%] tracking-[-0.01em]",
          // repo-rules-allow theme-tokens-only: replica of the outgoing reminder email document; mail clients ignore CSS variables.
          isDark ? "text-white" : "text-black",
        )}
      >
        {reminder.title}
      </h1>
      <p
        className={cn(
          "mt-1.5 text-[15px] leading-[130%]",
          // repo-rules-allow theme-tokens-only: replica of the outgoing reminder email document; mail clients ignore CSS variables.
          isDark ? "text-white/55" : "text-black/55",
        )}
      >
        {reminder.timeUntilEvent}
      </p>

      <div className="mt-7">
        <ReminderDetail
          isDark={isDark}
          label="When"
          value={`${reminder.eventDate} · ${reminder.eventTime}`}
        />
        {reminder.location ? (
          <ReminderDetail
            isDark={isDark}
            label="Where"
            value={reminder.location}
          />
        ) : null}
        {reminder.calendarName ? (
          <ReminderDetail
            isDark={isDark}
            label="Calendar"
            value={reminder.calendarName}
          />
        ) : null}
        {reminder.duration ? (
          <ReminderDetail
            isDark={isDark}
            label="Duration"
            value={reminder.duration}
          />
        ) : null}
      </div>

      <div className="pt-1.5">
        <Link
          href={eventUrl}
          className={cn(
            "inline-block rounded-xl border px-5 py-3 text-[15px] font-medium leading-none no-underline transition-colors",
            // repo-rules-allow theme-tokens-only: replica of the outgoing reminder email document; mail clients ignore CSS variables.
            isDark
              ? "border-white/15 bg-[#2a2a2a] text-white hover:bg-[#333]" // repo-rules-allow theme-tokens-only: replica of the outgoing reminder email document; mail clients ignore CSS variables.
              : "border-black/12 border-b-2 bg-white text-black hover:bg-black/[0.02]",
          )}
        >
          Open Event
        </Link>
      </div>

      <hr
        className={cn(
          "my-9 h-px border-0",
          isDark ? "bg-[#333]" : "bg-[#e5e5e5]",
        )}
      />

      <p
        className={cn(
          "mb-1.5 text-xs font-semibold leading-snug",
          isDark ? "text-[#8c8c8c]" : "text-[#737373]",
        )}
      >
        Solace
      </p>
      <p
        className={cn(
          "mb-1 text-xs leading-normal",
          isDark ? "text-[#8c8c8c]" : "text-[#737373]",
        )}
      >
        This reminder was sent because email notifications are enabled for your
        account.
      </p>
      <p
        className={cn(
          "m-0 text-xs leading-normal",
          isDark ? "text-[#8c8c8c]" : "text-[#737373]",
        )}
      >
        <Link
          href="/settings"
          className={cn(
            "underline",
            isDark ? "text-[#8c8c8c]" : "text-[#737373]",
          )}
        >
          Settings
        </Link>
        {" · "}
        <Link
          href="/privacy"
          className={cn(
            "underline",
            isDark ? "text-[#8c8c8c]" : "text-[#737373]",
          )}
        >
          Privacy
        </Link>
        {" · "}
        <Link
          href="/calendar"
          className={cn(
            "underline",
            isDark ? "text-[#8c8c8c]" : "text-[#737373]",
          )}
        >
          Calendar
        </Link>
      </p>
    </EventReminderBodyShell>
  );
}

type EventReminderMessageBodyLoadingProps = {
  isDark?: boolean;
  className?: string;
};

export function EventReminderMessageBodyLoading({
  isDark = false,
  className,
}: EventReminderMessageBodyLoadingProps) {
  // repo-rules-allow theme-tokens-only: skeleton sits on the fixed email-document surface of the reminder replica; mail clients ignore CSS variables.
  const skeleton = isDark ? "bg-white/10" : "bg-black/[0.06]";

  return (
    <EventReminderBodyShell
      isDark={isDark}
      className={className}
      aria-busy
    >
      <output className="sr-only">Loading event reminder…</output>
      <div className={cn("mb-7 size-9 animate-pulse rounded-md", skeleton)} />
      <div className={cn("h-7 w-3/5 max-w-[280px] animate-pulse rounded-md", skeleton)} />
      <div
        className={cn(
          "mt-2 h-4 w-2/5 max-w-[180px] animate-pulse rounded-md",
          skeleton,
        )}
      />
      <div className="mt-7 space-y-5">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="space-y-2">
            <div className={cn("h-3 w-12 animate-pulse rounded", skeleton)} />
            <div className={cn("h-5 w-full animate-pulse rounded-md", skeleton)} />
          </div>
        ))}
      </div>
      <div
        className={cn(
          "mt-6 h-11 w-[132px] animate-pulse rounded-xl",
          skeleton,
        )}
      />
      <div className={cn("my-9 h-px", isDark ? "bg-[#333]" : "bg-[#e5e5e5]")} />
      <div className={cn("h-3 w-14 animate-pulse rounded", skeleton)} />
      <div className={cn("mt-2 h-3 w-full animate-pulse rounded", skeleton)} />
      <div className={cn("mt-2 h-3 w-4/5 animate-pulse rounded", skeleton)} />
    </EventReminderBodyShell>
  );
}

function ReminderDetail({
  label,
  value,
  isDark,
}: {
  label: string;
  value: string;
  isDark: boolean;
}) {
  return (
    <div className="mb-[18px] last:mb-0">
      <div
        className={cn(
          "mb-1 text-[11px] font-semibold uppercase leading-[14px] tracking-[0.06em]",
          // repo-rules-allow theme-tokens-only: replica of the outgoing reminder email document; mail clients ignore CSS variables.
          isDark ? "text-white/55" : "text-[#737373]",
        )}
      >
        {label}
      </div>
      <div
        className={cn(
          "break-words text-base font-normal leading-[22px]",
          isDark ? "text-[#e5e5e5]" : "text-[#1a1a1a]",
        )}
      >
        {value}
      </div>
    </div>
  );
}
