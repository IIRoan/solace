"use client";

import { useId, useRef, useState } from "react";
import { Ban, UserRoundCheck } from "lucide-react";
import {
  describeSenderChange,
  isDomainEntry,
  parseSenderEntry,
  SENDER_LISTS_DESCRIPTION,
  SENDER_LISTS_ORDER_NOTICE,
  SENDER_LISTS_SERVER_NOTICE,
  SENDER_LISTS_TRUST_NOTICE,
  type SenderListEntry,
  type SenderListName,
  type SenderLists,
} from "@workspace/calendar-core";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import {
  PaletteButton,
  PaletteEmptyState,
  PaletteField,
  PaletteFieldError,
  PaletteIconBox,
  PaletteSection,
  PaletteSegmentedControl,
} from "@/components/command-palette/palette-ui";
import {
  PALETTE_INPUT_CLASS,
  PALETTE_STATIC_ROW_CLASS,
} from "@/components/command-palette/palette-styles";
import { MailFilterNotes, MailFiltersPage } from "./mail-filters-page";

const LIST_CHOICES = [
  { value: "blocked", label: "Block" },
  { value: "allowed", label: "Allow" },
] as const;

export function SenderListsPanel({
  goBack,
  connection,
  userId,
}: {
  goBack: () => void;
  connection: MailConnection | null;
  userId: string | null;
}) {
  const controller = useMailFilters(connection, userId);
  const { setSender, removeSender } = controller;

  return (
    <MailFiltersPage
      title="Blocked and allowed"
      subtitle={SENDER_LISTS_DESCRIPTION}
      goBack={goBack}
      controller={controller}
    >
      {(filters) => (
        <>
          <AddSenderForm lists={filters} saving={controller.saving} setSender={setSender} />
          {filters.blocked.length === 0 && filters.allowed.length === 0 ? (
            <PaletteEmptyState>You haven’t blocked or allowed anyone yet.</PaletteEmptyState>
          ) : (
            <>
              <SenderList list="blocked" entries={filters.blocked} removeSender={removeSender} />
              <SenderList list="allowed" entries={filters.allowed} removeSender={removeSender} />
            </>
          )}
          <MailFilterNotes notes={[SENDER_LISTS_ORDER_NOTICE, SENDER_LISTS_TRUST_NOTICE]} />
        </>
      )}
    </MailFiltersPage>
  );
}

function AddSenderForm({
  lists,
  saving,
  setSender,
}: {
  lists: SenderLists;
  saving: boolean;
  setSender: MailFiltersController["setSender"];
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [input, setInput] = useState("");
  const [list, setList] = useState<SenderListName>("blocked");
  const [submitted, setSubmitted] = useState(false);
  const { value: entry, error } = parseSenderEntry(input);
  const shownError = submitted ? error : undefined;

  const save = () => {
    if (!entry) {
      setSubmitted(true);
      inputRef.current?.focus();
      return;
    }
    // Keeps what was typed since the button was pressed, and everything after a failed save.
    setSender(entry, list, () => setInput((current) => (current === input ? "" : current)));
    setSubmitted(false);
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="mt-3 flex flex-col"
    >
      <PaletteField label="Address or domain" htmlFor={`${id}-entry`} hint={SENDER_LISTS_SERVER_NOTICE}>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            id={`${id}-entry`}
            type="text"
            inputMode="email"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setSubmitted(false);
            }}
            placeholder="name@example.com or example.com"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? `${id}-error` : `${id}-effect`}
            className={`${PALETTE_INPUT_CLASS} min-w-[220px] flex-1`}
          />
          <PaletteSegmentedControl
            label="What to do with this sender"
            value={list}
            options={LIST_CHOICES}
            onValueChange={setList}
          />
          <PaletteButton type="submit" variant="primary" loading={saving} className="h-11 md:h-9">
            Add
          </PaletteButton>
        </div>
        <PaletteFieldError id={`${id}-error`} message={shownError} />
        <p
          id={`${id}-effect`}
          aria-live="polite"
          className="text-[13px] leading-[1.45] text-foreground text-pretty wrap-anywhere empty:hidden"
        >
          {entry ? describeSenderChange(lists, entry, list) : null}
        </p>
      </PaletteField>
    </form>
  );
}

const LIST_LOOK = {
  blocked: { label: "Blocked", icon: Ban },
  allowed: { label: "Allowed", icon: UserRoundCheck },
} as const;

function SenderList({
  list,
  entries,
  removeSender,
}: {
  list: SenderListName;
  entries: SenderListEntry[];
  removeSender: MailFiltersController["removeSender"];
}) {
  const { label, icon: Icon } = LIST_LOOK[list];
  if (entries.length === 0) return null;
  return (
    <PaletteSection label={label}>
      <ul className="flex flex-col gap-1">
        {entries.map(({ id, address }) => {
          const name = isDomainEntry(address) ? address.slice(1) : address;
          return (
            <li key={id} className={PALETTE_STATIC_ROW_CLASS}>
              <PaletteIconBox boxed>
                <Icon className="size-4" />
              </PaletteIconBox>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] leading-[1.35] font-medium text-foreground wrap-anywhere">{name}</div>
                {isDomainEntry(address) ? (
                  <div className="mt-0.5 text-[13px] leading-[1.35] text-muted-foreground">
                    Everyone at this domain and its subdomains
                  </div>
                ) : null}
              </div>
              <PaletteButton
                onClick={() => removeSender(address, list)}
                aria-label={`Remove ${name} from ${label.toLowerCase()}`}
              >
                Remove
              </PaletteButton>
            </li>
          );
        })}
      </ul>
    </PaletteSection>
  );
}
