"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  afterPaint,
  describeSenderChange,
  isDomainEntry,
  MAIL_FILTERS_LOAD_FAILED,
  MAIL_FILTERS_OTHER_SCRIPT,
  SENDER_LISTS_ALLOW_NOTICE,
  SENDER_LISTS_SERVER_NOTICE,
  senderChangeAction,
  senderEntryList,
  senderEntryTargets,
  type SenderListName,
  type SenderLists,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { ConfirmationDialogContent, Dialog } from "@workspace/ui/components/ui/dialog";
import { PaletteSegmentedControl } from "@/components/command-palette/palette-ui";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { useUnlockedUserId } from "@/hooks/use-unlocked-user-id";

/** The sender a message menu asked about; `inSpam` makes allowing the first choice. */
export type SenderListRequest = { email: string; inSpam: boolean };

const TITLE = "Block or allow sender";
const DESCRIPTION = "This decides where new mail goes. Messages you already have stay where they are.";

/** Blocks or allows a message's sender, after showing exactly which address or domain that covers. */
export function SenderListDialog({
  request,
  connection,
  onClose,
}: {
  request: SenderListRequest | null;
  connection: MailConnection | null;
  onClose: () => void;
}) {
  // Radix gives focus back only to its own trigger, and the menu this opens from is gone by then.
  const lastFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && !target.closest("[role='dialog'], [role='menu']")) lastFocus.current = target;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);
  const close = () => {
    onClose();
    afterPaint(() => lastFocus.current?.focus());
  };

  return (
    <Dialog open={request !== null} onOpenChange={(open) => (open ? undefined : close())}>
      {request ? (
        <SenderListDialogBody
          key={request.email}
          request={request}
          connection={connection}
          onClose={close}
        />
      ) : null}
    </Dialog>
  );
}

function SenderListDialogBody({
  request,
  connection,
  onClose,
}: {
  request: SenderListRequest;
  connection: MailConnection | null;
  onClose: () => void;
}) {
  const controller = useMailFilters(connection, useUnlockedUserId());
  const { filters, loadFailed, retry } = controller;
  const targets = senderEntryTargets(request.email);

  if (filters && targets && !filters.otherScript) {
    return (
      <SenderChoice
        lists={filters}
        targets={[targets.address, targets.domain]}
        inSpam={request.inSpam}
        setSender={controller.setSender}
        onClose={onClose}
      />
    );
  }
  return (
    <ConfirmationDialogContent
      title={TITLE}
      description={
        filters?.otherScript
          ? MAIL_FILTERS_OTHER_SCRIPT
          : loadFailed
            ? `${MAIL_FILTERS_LOAD_FAILED}.`
            : "Loading your lists…"
      }
    >
      <Button variant="outline" size="sm" onClick={onClose}>
        Close
      </Button>
      {loadFailed ? (
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      ) : null}
    </ConfirmationDialogContent>
  );
}

function SenderChoice({
  lists,
  targets,
  inSpam,
  setSender,
  onClose,
}: {
  lists: SenderLists;
  targets: [address: string, domain: string];
  inSpam: boolean;
  setSender: MailFiltersController["setSender"];
  onClose: () => void;
}) {
  const id = useId();
  const [entry, setEntry] = useState(targets[0]);
  const [picked, setPicked] = useState<SenderListName | "none" | null>(null);
  const stored = senderEntryList(lists, entry);
  const choice = picked ?? stored ?? (inSpam ? "allowed" : "blocked");
  const list = choice === "none" ? null : choice;
  const unchanged = list === stored;

  return (
    <ConfirmationDialogContent
      title={TITLE}
      description={DESCRIPTION}
      details={
        <>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1.5 text-[13px] font-medium text-muted-foreground">Applies to</legend>
            {targets.map((target) => (
              <label
                key={target}
                className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 transition-colors hover:bg-hover has-checked:bg-hover"
              >
                <input
                  type="radio"
                  name={`${id}-target`}
                  checked={target === entry}
                  onChange={() => {
                    setEntry(target);
                    setPicked(null);
                  }}
                  className="size-4 shrink-0 cursor-pointer accent-accent"
                />
                <span className="min-w-0 flex-1 text-[14px] leading-[1.35] text-foreground wrap-anywhere">
                  {isDomainEntry(target) ? `Everyone at ${target.slice(1)}` : target}
                </span>
              </label>
            ))}
          </fieldset>
          <PaletteSegmentedControl
            label="New mail from this sender"
            value={choice}
            options={[
              { value: "blocked", label: "Block" },
              { value: "allowed", label: "Allow" },
              ...(stored ? [{ value: "none", label: "Not listed" } as const] : []),
            ]}
            onValueChange={setPicked}
          />
          <p aria-live="polite" className="text-foreground text-pretty">
            {describeSenderChange(lists, entry, list)}
          </p>
          <p className="text-[13px] leading-[1.45] text-muted-foreground text-pretty">
            {list === "allowed" ? `${SENDER_LISTS_ALLOW_NOTICE} ` : null}
            {SENDER_LISTS_SERVER_NOTICE}
          </p>
        </>
      }
    >
      <Button variant="outline" size="sm" onClick={onClose}>
        {unchanged ? "Close" : "Cancel"}
      </Button>
      {unchanged ? null : (
        <Button
          size="sm"
          onClick={() => {
            setSender(entry, list);
            onClose();
          }}
        >
          {senderChangeAction(entry, list)}
        </Button>
      )}
    </ConfirmationDialogContent>
  );
}
