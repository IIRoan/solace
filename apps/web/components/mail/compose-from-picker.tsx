"use client";

import { useId, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui/components/ui/popover";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import {
  isPlusSender,
  listMailSenders,
  parsePlusSenderInput,
  plusSenderBase,
  PLUS_SENDER_LABELS,
} from "@workspace/calendar-core";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { SenderAvatar } from "./mail-avatar";
import { COMPOSE_MENU_CLASS, ComposeMenuHeading, ComposeMenuNote } from "./compose-menu";

const PILL_CLASS =
  "inline-flex h-8 min-w-0 max-w-full items-center gap-2 rounded-full pl-1 pr-2 text-sm";

function IdentityLabel({ name, email, plus }: { name?: string | null; email: string; plus: boolean }) {
  return (
    <>
      {/* A phone has room for one of them, and only the address tells a plus address from the usual one. */}
      <span className={cn("truncate text-foreground", name && plus && "hidden sm:inline")}>{name || email}</span>
      {name ? <span className={cn("truncate text-muted-foreground", plus ? "text-foreground sm:text-muted-foreground" : "hidden sm:inline")}>{email}</span> : null}
    </>
  );
}

function PlusSenderField({ base, onUse }: { base: JmapIdentity; onUse: (senderId: string) => void }) {
  const id = useId();
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [localPart, domain] = base.email.split("@");
  const use = () => {
    const parsed = parsePlusSenderInput(base, tag);
    if (parsed.error === undefined) onUse(parsed.senderId);
    else setError(parsed.error);
  };

  return (
    <div className="mt-1 border-t border-[var(--border-tertiary)] px-2.5 pt-2 pb-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {PLUS_SENDER_LABELS.title}
      </label>
      <div className="mt-1.5 flex items-center gap-2">
        <div
          data-field
          className={cn(
            "flex h-9 min-w-0 flex-1 items-center rounded-lg border border-input-border px-2.5 text-sm",
            error && "border-destructive",
          )}
        >
          <span aria-hidden className="max-w-[45%] shrink-0 truncate text-muted-foreground">{localPart}+</span>
          <input
            id={id}
            value={tag}
            onChange={(event) => {
              setTag(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              // The menu is a portal inside compose, whose own shortcuts must not see this Enter.
              event.preventDefault();
              event.stopPropagation();
              use();
            }}
            placeholder={PLUS_SENDER_LABELS.placeholder}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-help`}
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-foreground placeholder:text-muted-foreground max-md:text-base"
          />
          <span aria-hidden className="max-w-[40%] shrink-0 truncate text-muted-foreground">@{domain}</span>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={use}>
          {PLUS_SENDER_LABELS.use}
        </Button>
      </div>
      <p
        id={`${id}-help`}
        role={error ? "alert" : undefined}
        className={cn("mt-1.5 text-[11.5px] leading-snug", error ? "text-destructive" : "text-muted-foreground")}
      >
        {error ?? PLUS_SENDER_LABELS.help}
      </p>
    </div>
  );
}

/** The sender pill: a menu of the addresses this account can send from, each with the signature it brings, and a field for a plus address. */
export function ComposeFromPicker({
  id,
  identities,
  message,
  selected,
  fallbackEmail,
  disabled,
  describedBy,
  signatureNameFor,
  onChange,
}: {
  id: string;
  identities: JmapIdentity[];
  /** The message being answered, whose plus addresses are offered too. */
  message: JmapEmailMessage | null;
  selected: JmapIdentity | null;
  fallbackEmail: string;
  disabled: boolean;
  describedBy?: string;
  signatureNameFor: (identityId: string) => string | null;
  onChange: (identityId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const email = selected?.email ?? fallbackEmail;

  if (identities.length === 0) {
    return (
      <span id={id} className={cn(PILL_CLASS, "text-muted-foreground")}>
        <SenderAvatar name={selected?.name || email} email={email} className="size-6 shrink-0" />
        <IdentityLabel name={selected?.name} email={email} plus={isPlusSender(selected?.id ?? "")} />
      </span>
    );
  }

  const senders = listMailSenders(identities, selected?.id, message);
  const plusBase = plusSenderBase(identities, selected?.id);
  const hasSignatures = senders.some((sender) => signatureNameFor(sender.id));
  const choose = (senderId: string) => {
    setOpen(false);
    onChange(senderId);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-describedby={describedBy}
          className={cn(
            PILL_CLASS,
            "cursor-pointer transition-colors hover:bg-[var(--bg-overlay-tertiary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
            open && "bg-[var(--bg-overlay-tertiary)]",
          )}
        >
          <SenderAvatar name={selected?.name || email} email={email} className="size-6 shrink-0" />
          <IdentityLabel name={selected?.name} email={email} plus={isPlusSender(selected?.id ?? "")} />
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className={cn(COMPOSE_MENU_CLASS, "w-[25rem]")}>
        <ComposeMenuHeading>Send from</ComposeMenuHeading>
        {senders.map((identity) => {
          const isSelected = identity.id === selected?.id;
          const signature = signatureNameFor(identity.id);
          return (
            <button
              key={identity.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => choose(identity.id)}
              className="flex min-h-[52px] w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <SenderAvatar name={identity.name || identity.email} email={identity.email} className="size-8 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col leading-[1.35]">
                <span className="truncate text-sm font-medium text-foreground">{identity.name || identity.email}</span>
                {identity.name ? <span className="truncate text-xs text-muted-foreground">{identity.email}</span> : null}
                {signature ? <span className="truncate text-xs text-muted-foreground/80">Signature: {signature}</span> : null}
              </span>
              {isSelected ? <Check aria-hidden className="size-4 shrink-0 text-accent" /> : null}
            </button>
          );
        })}
        {plusBase ? <PlusSenderField key={plusBase.id} base={plusBase} onUse={choose} /> : null}
        {hasSignatures ? <ComposeMenuNote>Each address brings its own default signature.</ComposeMenuNote> : null}
      </PopoverContent>
    </Popover>
  );
}
