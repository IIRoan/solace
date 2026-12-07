"use client";

import { Dropdown, DropdownItem, DropdownSection, Icon } from "@workspace/ui/solace";
import type { JmapMailbox } from "@/lib/mail/types";
import { getMailboxDisplayName } from "@/lib/mail/mail-mailbox-roles";
import { ReaderActionIcon } from "./message-reader-action-button";

export function MessageReaderMoveMenu({
  mailboxes,
  disabled,
  side = "bottom",
  onMove,
}: {
  mailboxes: JmapMailbox[];
  disabled: boolean;
  side?: "top" | "bottom";
  onMove: (mailboxId: string) => void;
}) {
  if (mailboxes.length === 0) return null;
  return (
    <Dropdown
      width={224}
      side={side}
      trigger={<ReaderActionIcon disabled={disabled} icon={Icon.MoveMailbox} tooltip="Move to" />}
    >
      <DropdownSection label="Move to">
        {mailboxes.map((mailbox) => (
          <DropdownItem
            key={mailbox.id}
            icon={Icon.Folder}
            label={getMailboxDisplayName(mailbox)}
            onSelect={() => onMove(mailbox.id)}
          />
        ))}
      </DropdownSection>
    </Dropdown>
  );
}
