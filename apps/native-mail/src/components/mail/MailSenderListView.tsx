import { useState } from "react";
import {
  describeSenderChange,
  isDomainEntry,
  SENDER_LISTS_ALLOW_NOTICE,
  SENDER_LISTS_SERVER_NOTICE,
  senderChangeAction,
  senderEntryList,
  senderEntryTargets,
  type SenderListName,
  type SenderLists,
} from "@workspace/calendar-core";
import { SheetNavButton } from "@workspace/native-core/components/sheet/SheetNavButton";
import {
  SheetButton,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { MailFiltersState } from "@/components/settings/MailFiltersState";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";

/** Blocks or allows a message's sender, after showing exactly which address or domain that covers. */
export function MailSenderListView({
  address,
  inSpam,
  onBack,
  onClose,
}: {
  address: string;
  /** Mail that is in Spam starts on Allow. */
  inSpam: boolean;
  onBack: () => void;
  onClose: () => void;
}) {
  const controller = useMailFilters();
  const targets = senderEntryTargets(address);
  return (
    <SheetScroll>
      <SheetNavButton label="Actions" onPress={onBack} />
      <MailFiltersState controller={controller}>
        {(filters) =>
          targets ? (
            <SenderChoice
              lists={filters}
              targets={[targets.address, targets.domain]}
              inSpam={inSpam}
              setSender={controller.setSender}
              onClose={onClose}
            />
          ) : null
        }
      </MailFiltersState>
    </SheetScroll>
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
  const [entry, setEntry] = useState(targets[0]);
  const [picked, setPicked] = useState<SenderListName | "none" | null>(null);
  const stored = senderEntryList(lists, entry);
  const choice = picked ?? stored ?? (inSpam ? "allowed" : "blocked");
  const list = choice === "none" ? null : choice;
  const choices = [
    { value: "blocked", label: "Block" },
    { value: "allowed", label: "Allow" },
    ...(stored ? [{ value: "none", label: "Not listed" } as const] : []),
  ] as const;

  return (
    <>
      <SheetSection title="Applies to">
        <SheetGroup>
          {targets.map((target) => (
            <SheetItem
              key={target}
              wrap
              label={isDomainEntry(target) ? `Everyone at ${target.slice(1)}` : target}
              checked={target === entry}
              onPress={() => {
                setEntry(target);
                setPicked(null);
              }}
              accessibilityRole="radio"
              accessibilityState={{ checked: target === entry }}
            />
          ))}
        </SheetGroup>
      </SheetSection>
      <SheetSection title="New mail">
        <SheetGroup>
          {choices.map(({ value, label }) => (
            <SheetItem
              key={value}
              label={label}
              checked={value === choice}
              onPress={() => setPicked(value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: value === choice }}
            />
          ))}
        </SheetGroup>
        <SheetMessage text={describeSenderChange(lists, entry, list)} />
      </SheetSection>
      {list === stored ? null : (
        <SheetButton
          label={senderChangeAction(entry, list)}
          onPress={() => {
            setSender(entry, list);
            onClose();
          }}
        />
      )}
      <SheetMessage
        text={[
          "Messages you already have stay where they are.",
          list === "allowed" ? SENDER_LISTS_ALLOW_NOTICE : "",
          SENDER_LISTS_SERVER_NOTICE,
        ]
          .filter(Boolean)
          .join(" ")}
      />
    </>
  );
}
