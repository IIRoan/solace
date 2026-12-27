"use client";

import { useState } from "react";
import { ChevronDown, Tag, Users } from "lucide-react";
import {
  parseSubAddress,
  type MailRecipientSummary,
  type SummarizedMailRecipient,
} from "@workspace/calendar-core";
import { DROPDOWN_PANEL_ROW_CLASS, DropdownPanel } from "@workspace/ui/solace";
import { cn } from "@workspace/ui/lib/utils";
import { SenderAvatar } from "@/components/mail/mail-avatar";
import { RecipientActions } from "@/components/mail/recipient-popover";

const GROUP_LABELS = { to: "To", cc: "Cc", bcc: "Bcc" } as const;

/** The plus-tag the user was reached at, in the accent so it stands out from the rest of the address. */
export function SelfTag({ tag }: { tag: string }) {
  return <span className="font-mono text-accent">+{tag}</span>;
}

/** "to you & 2 others", opening the full To, Cc and Bcc list. */
export function MessageReaderRecipients({
  summary,
  standalone = false,
}: {
  summary: MailRecipientSummary;
  standalone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const lead = summary.people[0];
  if (!lead) return null;
  const others = summary.people.length - 1;

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setExpanded(null);
  };

  return (
    <DropdownPanel
      open={open}
      onOpenChange={onOpenChange}
      align="start"
      width={320}
      trigger={
        <button
          type="button"
          className={cn(
            "-mx-1 inline-flex min-h-6 min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 text-left transition-colors hover:text-foreground data-[state=open]:text-foreground",
            // Beside the sender's address a long name leaves that address some room.
            standalone ? "max-w-full" : "max-w-[65%] only:max-w-full",
          )}
        >
          {standalone && <Users aria-hidden className="mr-1 size-4 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 truncate">
            <span className="sr-only">Recipients: </span>
            {standalone ? "To" : "to"} {lead.self ? "you" : lead.name || lead.email}
            {lead.self && summary.selfTag ? <SelfTag tag={summary.selfTag} /> : null}
            {others > 0 ? ` & ${others} ${others === 1 ? "other" : "others"}` : null}
          </span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
        </button>
      }
    >
      <div className="max-h-[min(420px,60dvh)] overflow-y-auto p-1">
        {summary.groups.map((group) => (
          <div key={group.kind} className="flex flex-col gap-1 py-0.5">
            <p className="px-2 pt-1.5 text-xs font-medium text-[var(--text-tertiary)]">
              {GROUP_LABELS[group.kind]}
            </p>
            {group.recipients.map((recipient, index) => {
              const id = `${group.kind}:${index}`;
              const isOpen = expanded === id;
              return (
                <div key={id}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : id)}
                    className={cn(DROPDOWN_PANEL_ROW_CLASS, "h-auto gap-2.5 py-1.5", isOpen && "bg-[var(--bg-cell-hover)]")}
                  >
                    <SenderAvatar email={recipient.email} name={recipient.name ?? undefined} className="size-7" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">
                        {recipient.name || recipient.email}
                        {recipient.self ? (
                          <span className="font-normal text-[var(--text-tertiary)]"> · you</span>
                        ) : null}
                      </span>
                      {recipient.name ? (
                        <span className="block truncate text-xs text-[var(--text-secondary)]">
                          <RecipientAddress recipient={recipient} />
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {isOpen ? (
                    <RecipientActions
                      name={recipient.name}
                      email={recipient.email}
                      onDone={() => onOpenChange(false)}
                      className="pl-9"
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
        {summary.selfTag ? (
          <p className="mt-1 flex items-center gap-1.5 border-t border-[var(--border-tertiary)] px-2 pt-2 pb-1 text-xs text-[var(--text-tertiary)]">
            <Tag className="size-3 shrink-0 text-accent" strokeWidth={2.25} aria-hidden />
            <span>
              Sent to your <SelfTag tag={summary.selfTag} /> address
            </span>
          </p>
        ) : null}
      </div>
    </DropdownPanel>
  );
}

function RecipientAddress({ recipient }: { recipient: SummarizedMailRecipient }) {
  const parsed = parseSubAddress(recipient.email);
  if (!recipient.self || !parsed.tag) return <>{recipient.email}</>;
  return (
    <>
      {parsed.baseUser}
      <SelfTag tag={parsed.tag} />@{parsed.domain}
    </>
  );
}
