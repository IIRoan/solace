"use client";

import { useId, useState, type ReactElement } from "react";
import { Trash2 } from "lucide-react";
import {
  EMPTY_MAIL_RULE_FORM,
  FOREIGN_MAIL_RULE_SUMMARY,
  FOREIGN_MAIL_RULE_TITLE,
  MAIL_RULES_DESCRIPTION,
  MAIL_RULES_MAX,
  MAIL_RULES_ORDER_NOTICE,
  MAIL_RULES_SERVER_NOTICE,
  mailRuleFolders,
  mailRuleNote,
  mailRuleSummary,
  mailRuleTitle,
  mailRuleToForm,
  parseMailRuleForm,
  type MailFilters,
  type MailRule,
  type MailRuleEntry,
  type MailRuleForm,
  type MailRuleFormErrors,
} from "@workspace/calendar-core";
import { ConfirmationDialogContent, Dialog, DialogTrigger } from "@workspace/ui/components/ui/dialog";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { sortMailboxesForSidebar } from "@/lib/mail/mail-mailbox-roles";
import type { JmapMailbox } from "@/lib/mail/types";
import { SettingToggleRow, ToggleIndicator } from "@/components/command-palette/setting-toggle-row";
import {
  PaletteButton,
  PaletteEmptyState,
  PaletteField,
  PaletteFieldError,
  PaletteFormFooter,
  PaletteNavRow,
  PaletteSection,
  PaletteSelect,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { PALETTE_INPUT_CLASS } from "@/components/command-palette/palette-styles";
import { MailFilterNotes, MailFiltersPage } from "./mail-filters-page";
import { MoveButton } from "./mailbox-manager";

/** One opening of the form, with the rule as it was then; a new rule has none yet. */
type Editing = { stored: { id: string; rule: MailRule } | null };

const NO_FOLDER = "none";
const MAILING_LIST_OPTIONS = [
  { value: "none", label: "Doesn’t matter" },
  { value: "any", label: "Any mailing list" },
  { value: "one", label: "One mailing list" },
] as const;

/** Asks before a rule is deleted; `children` is the button that does. */
function DeleteRuleDialog({
  title,
  onConfirm,
  children,
}: {
  title: string;
  onConfirm: () => void;
  children: ReactElement;
}) {
  // Held from the moment it opened, so it deletes the rule as it was then or not at all.
  const [confirm, setConfirm] = useState<{ run: () => void } | null>(null);
  return (
    <Dialog open={confirm !== null} onOpenChange={(open) => setConfirm(open ? { run: onConfirm } : null)}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <ConfirmationDialogContent
        title="Delete this rule?"
        description={`${title}. New mail is no longer sorted by it.`}
      >
        <PaletteButton onClick={() => setConfirm(null)}>Keep rule</PaletteButton>
        <PaletteButton
          variant="destructive"
          onClick={() => {
            setConfirm(null);
            confirm?.run();
          }}
        >
          Delete rule
        </PaletteButton>
      </ConfirmationDialogContent>
    </Dialog>
  );
}

export function MailRulesPanel({
  goBack,
  connection,
  userId,
}: {
  goBack: () => void;
  connection: MailConnection | null;
  userId: string | null;
}) {
  const controller = useMailFilters(connection, userId);
  const { save, saving } = controller;
  const folders = sortMailboxesForSidebar(controller.filters?.folders ?? []);
  const [editing, setEditing] = useState<Editing | null>(null);

  if (editing) {
    const { stored } = editing;
    const close = () => setEditing(null);
    // A save can be answered after its form closed; another rule's form may be open by then.
    const closeThis = () => setEditing((current) => (current === editing ? null : current));
    return (
      <PaletteView title={stored ? "Edit rule" : "New rule"} backLabel="Rules" onBack={close}>
        <MailRuleFormView
          opened={stored?.rule ?? null}
          folders={folders}
          saving={saving}
          onCancel={close}
          onSave={(rule) =>
            save(
              stored
                ? { type: "saveRule", id: stored.id, rule, opened: stored.rule }
                : { type: "saveRule", id: null, rule },
              closeThis,
            )
          }
          onDelete={
            stored
              ? () => {
                  close();
                  save({ type: "deleteRule", id: stored.id, opened: stored.rule });
                }
              : undefined
          }
        />
      </PaletteView>
    );
  }

  return (
    <MailFiltersPage title="Rules" subtitle={MAIL_RULES_DESCRIPTION} goBack={goBack} controller={controller}>
      {(filters) => {
        const full = filters.rules.length >= MAIL_RULES_MAX;
        return (
          <>
            <PaletteSection>
              <PaletteNavRow
                label="New rule"
                disabled={full}
                description={full ? `You can keep up to ${MAIL_RULES_MAX} rules.` : undefined}
                trailing={null}
                onClick={() => setEditing({ stored: null })}
              />
            </PaletteSection>
            {filters.rules.length === 0 ? (
              <PaletteEmptyState>No rules yet.</PaletteEmptyState>
            ) : (
              <PaletteSection label="Runs from top to bottom">
                <ol className="flex flex-col gap-1">
                  {filters.rules.map((entry, index) => (
                    <MailRuleRow
                      key={entry.id}
                      entry={entry}
                      index={index}
                      filters={filters}
                      save={save}
                      onEdit={(rule) => setEditing({ stored: { id: entry.id, rule } })}
                    />
                  ))}
                </ol>
              </PaletteSection>
            )}
            <MailFilterNotes notes={[MAIL_RULES_ORDER_NOTICE, MAIL_RULES_SERVER_NOTICE]} />
          </>
        );
      }}
    </MailFiltersPage>
  );
}

function MailRuleRow({
  entry,
  index,
  filters,
  save,
  onEdit,
}: {
  entry: MailRuleEntry;
  index: number;
  filters: MailFilters;
  save: MailFiltersController["save"];
  onEdit: (rule: MailRule) => void;
}) {
  const { id, enabled, rule, foreign } = entry;
  const title = rule ? mailRuleTitle(rule) : FOREIGN_MAIL_RULE_TITLE;
  const note = mailRuleNote(entry, filters);
  const name = `rule ${index + 1}`;
  const move = (by: 1 | -1) => () => save({ type: "moveRule", id, to: index + by });
  const copy = (
    <>
      <span aria-hidden="true" className="w-5 shrink-0 text-right text-[13px] tabular-nums text-muted-foreground">
        {index + 1}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={`text-[14px] leading-[1.35] font-medium wrap-anywhere ${enabled ? "text-foreground" : "text-muted-foreground"}`}
        >
          {title}
        </span>
        <span className="text-[13px] leading-[1.35] text-muted-foreground wrap-anywhere">
          {rule ? mailRuleSummary(rule, filters.folders) : FOREIGN_MAIL_RULE_SUMMARY}
        </span>
        {note ? <span className="text-[13px] leading-[1.35] text-foreground text-pretty">{note}</span> : null}
      </span>
    </>
  );
  const copyClass = "flex min-w-0 flex-1 basis-60 items-center gap-3 rounded-[10px] py-2 pr-2 pl-1 text-left";

  return (
    <li className="-mx-3 flex w-[calc(100%+1.5rem)] flex-wrap items-center justify-end gap-x-1 rounded-[10px] px-2 transition-colors hover:bg-hover">
      {rule ? (
        <button
          type="button"
          onClick={() => onEdit(rule)}
          className={`${copyClass} min-h-[52px] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring`}
        >
          {copy}
        </button>
      ) : (
        <div className={`${copyClass} min-h-[52px]`}>{copy}</div>
      )}
      <span className="flex shrink-0 items-center gap-1 pb-1.5 sm:pb-0">
        {rule ? null : (
          <DeleteRuleDialog title={title} onConfirm={() => save({ type: "deleteRule", id, opened: foreign })}>
            <button
              type="button"
              aria-label={`Delete ${name}`}
              className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Trash2 className="size-4" />
            </button>
          </DeleteRuleDialog>
        )}
        <MoveButton direction="up" name={name} onMove={index > 0 ? move(-1) : null} />
        <MoveButton direction="down" name={name} onMove={index < filters.rules.length - 1 ? move(1) : null} />
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`Use ${name}`}
          onClick={() => save({ type: "enableRule", id, enabled: !enabled })}
          className="flex min-h-9 cursor-pointer items-center rounded-full px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ToggleIndicator checked={enabled} />
        </button>
      </span>
    </li>
  );
}

function MailRuleFormView({
  opened,
  folders,
  saving,
  onCancel,
  onSave,
  onDelete,
}: {
  opened: MailRule | null;
  folders: JmapMailbox[];
  saving: boolean;
  onCancel: () => void;
  onSave: (rule: MailRule) => void;
  onDelete?: () => void;
}) {
  const id = useId();
  const [form, setForm] = useState(opened ? mailRuleToForm(opened) : EMPTY_MAIL_RULE_FORM);
  const [submitted, setSubmitted] = useState(false);
  const errors: MailRuleFormErrors = submitted ? parseMailRuleForm(form, folders).errors : {};
  const patch = (next: Partial<MailRuleForm>) => setForm((current) => ({ ...current, ...next }));
  const textField = (field: "from" | "to" | "listId", placeholder: string) => (
    <>
      <input
        id={`${id}-${field}`}
        type="text"
        value={form[field]}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onChange={(event) => patch({ [field]: event.target.value })}
        className={PALETTE_INPUT_CLASS}
        aria-invalid={errors[field] ? true : undefined}
        aria-describedby={errors[field] ? `${id}-${field}-error` : undefined}
      />
      <PaletteFieldError id={`${id}-${field}-error`} message={errors[field]} />
    </>
  );

  const submit = () => {
    setSubmitted(true);
    const { rule, errors: found } = parseMailRuleForm(form, folders);
    if (rule) {
      onSave(rule);
      return;
    }
    const field = (["from", "to", "listId", "moveTo"] as const).find((key) => found[key]);
    if (field) document.getElementById(`${id}-${field}`)?.focus();
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <PaletteSection label="When new mail fits all of these">
        <PaletteField label="From" htmlFor={`${id}-from`} hint={errors.from ? undefined : "Addresses or domains, with commas between several."}>
          {textField("from", "orders@example.com, example.org")}
        </PaletteField>
        <PaletteField label="Sent to" htmlFor={`${id}-to`} hint={errors.to ? undefined : "Your address with a tag works too, or an address a list sends to."}>
          {textField("to", "you+receipts@example.com")}
        </PaletteField>
        <PaletteField label="Mailing list" htmlFor={`${id}-list`}>
          <PaletteSelect
            id={`${id}-list`}
            label="Mailing list"
            value={form.mailingList}
            options={MAILING_LIST_OPTIONS}
            onValueChange={(mailingList) => patch({ mailingList })}
          />
        </PaletteField>
        {form.mailingList === "one" ? (
          <PaletteField
            label="List-ID"
            htmlFor={`${id}-listId`}
            hint={errors.listId ? undefined : "The name a list puts in the List-ID header of its mail."}
          >
            {textField("listId", "news.example.com")}
          </PaletteField>
        ) : null}
        <p className="text-[13px] leading-[1.45] text-muted-foreground text-pretty">{MAIL_RULES_SERVER_NOTICE}</p>
      </PaletteSection>
      <PaletteSection label="Do this">
        <PaletteField label="Move to" htmlFor={`${id}-moveTo`}>
          <PaletteSelect
            id={`${id}-moveTo`}
            label="Move to"
            value={form.moveTo ?? NO_FOLDER}
            options={[
              { value: NO_FOLDER, label: "Don’t move" },
              ...mailRuleFolders(folders, form.moveTo).map((folder) => ({ value: folder.id, label: folder.label })),
            ]}
            onValueChange={(value) => patch({ moveTo: value === NO_FOLDER ? null : value })}
            errorId={errors.moveTo ? `${id}-moveTo-error` : undefined}
          />
          <PaletteFieldError id={`${id}-moveTo-error`} message={errors.moveTo} />
        </PaletteField>
        <SettingToggleRow
          label="Mark as read"
          description="No notification is sent for mail that arrives read"
          checked={form.markRead}
          onToggle={() => patch({ markRead: !form.markRead })}
        />
      </PaletteSection>
      <PaletteFormFooter
        formError={errors.form}
        saving={saving}
        onCancel={onCancel}
        deleteAction={
          opened && onDelete ? (
            <DeleteRuleDialog title={mailRuleTitle(opened)} onConfirm={onDelete}>
              <PaletteButton variant="destructive" className="mr-auto" disabled={saving}>
                Delete
              </PaletteButton>
            </DeleteRuleDialog>
          ) : null
        }
      />
    </form>
  );
}
