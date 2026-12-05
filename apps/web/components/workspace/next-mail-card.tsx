"use client";

import { NextCard } from "@workspace/ui/components/layout";
import { formatAddress } from "@/components/mail/mail-helpers";
import { SenderAvatar } from "@/components/mail/mail-avatar";
import { useInboxSummary } from "@/hooks/use-inbox-summary";
import { buildMailUrlFromIds } from "@/lib/mail/mail-url";

/** The newest unread mail, at the foot of Calendar; nothing once everything is read. */
export function NextMailCard({ className }: { className?: string }) {
  const { newest } = useInboxSummary();
  if (!newest) return null;
  const sender = newest.from?.[0];
  return (
    <NextCard
      className={className}
      href={buildMailUrlFromIds("inbox", newest.id)}
      label="New mail"
      leading={<SenderAvatar email={sender?.email ?? ""} name={sender?.name ?? undefined} className="size-[42px] shrink-0" />}
      title={formatAddress(newest.from)}
      detail={newest.subject || "(No subject)"}
    />
  );
}
