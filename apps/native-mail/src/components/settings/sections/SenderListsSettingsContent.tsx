import { useState } from "react";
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
import { SettingsPage } from "@workspace/native-core/components/settings/SettingsPage";
import {
  SheetButton,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";
import { MailFiltersState } from "../MailFiltersState";
import { IconButton } from "./MailboxesSettingsContent";

const LIST_CHOICES = [
  { list: "blocked", label: "Block" },
  { list: "allowed", label: "Allow" },
] as const;

export function SenderListsSettingsContent() {
  const controller = useMailFilters();
  const { setSender, removeSender, saving } = controller;
  return (
    <SettingsPage title="Blocked and allowed">
      <MailFiltersState controller={controller}>
        {(filters) => (
          <SheetScroll>
            <AddSenderForm lists={filters} saving={saving} setSender={setSender} />
            {filters.blocked.length === 0 && filters.allowed.length === 0 ? (
              <SheetMessage text="You haven’t blocked or allowed anyone yet." />
            ) : (
              <>
                <SenderList list="blocked" entries={filters.blocked} removeSender={removeSender} />
                <SenderList list="allowed" entries={filters.allowed} removeSender={removeSender} />
              </>
            )}
            <SheetMessage
              text={`${SENDER_LISTS_DESCRIPTION}\n\n${SENDER_LISTS_ORDER_NOTICE}\n\n${SENDER_LISTS_TRUST_NOTICE}`}
            />
          </SheetScroll>
        )}
      </MailFiltersState>
    </SettingsPage>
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
  const [input, setInput] = useState("");
  const [list, setList] = useState<SenderListName>("blocked");
  const [submitted, setSubmitted] = useState(false);
  const { value: entry, error } = parseSenderEntry(input);

  const save = () => {
    setSubmitted(!entry);
    if (!entry) return;
    // Keeps what was typed since the button was pressed, and everything after a failed save.
    setSender(entry, list, () => setInput((current) => (current === input ? "" : current)));
  };

  return (
    <>
      <SheetSection title="Address or domain" footer={SENDER_LISTS_SERVER_NOTICE}>
        <SheetGroup>
          <SheetTextField
            value={input}
            onChangeText={(text) => {
              setInput(text);
              setSubmitted(false);
            }}
            onSubmitEditing={save}
            placeholder="name@example.com or example.com"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            accessibilityLabel="Address or domain"
          />
        </SheetGroup>
        {submitted && error ? <SheetMessage tone="destructive" text={error} /> : null}
      </SheetSection>
      <SheetSection>
        <SheetGroup>
          {LIST_CHOICES.map((choice) => (
            <SheetItem
              key={choice.list}
              label={choice.label}
              checked={list === choice.list}
              onPress={() => setList(choice.list)}
              accessibilityRole="radio"
              accessibilityState={{ checked: list === choice.list }}
            />
          ))}
        </SheetGroup>
        {entry ? <SheetMessage text={describeSenderChange(lists, entry, list)} /> : null}
      </SheetSection>
      <SheetButton label="Add" icon="plus" pending={saving} disabled={!input.trim()} onPress={save} />
    </>
  );
}

function SenderList({
  list,
  entries,
  removeSender,
}: {
  list: SenderListName;
  entries: SenderListEntry[];
  removeSender: MailFiltersController["removeSender"];
}) {
  if (entries.length === 0) return null;
  return (
    <SheetSection title={list === "blocked" ? "Blocked" : "Allowed"}>
      <SheetGroup>
        {entries.map(({ id, address }) => {
          const name = isDomainEntry(address) ? address.slice(1) : address;
          return (
            <SheetItem
              key={id}
              wrap
              label={name}
              detail={isDomainEntry(address) ? "Everyone at this domain and its subdomains" : undefined}
              trailing={
                <IconButton
                  name="x"
                  onPress={() => removeSender(address, list)}
                  label={`Remove ${name} from ${list}`}
                />
              }
            />
          );
        })}
      </SheetGroup>
    </SheetSection>
  );
}
