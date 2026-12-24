import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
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
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  SettingsPage,
  useSettingsBack,
  useSettingsNavigator,
} from "@workspace/native-core/components/settings/SettingsPage";
import { SheetSubPage } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetSwitchItem,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { Switch } from "@workspace/native-core/components/ui/Switch";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useMailFilters, type MailFiltersController } from "@/hooks/use-mail-filters";
import { EDIT_RULE_PREFIX, NEW_RULE_PAGE } from "@/lib/mail/mail-settings-pages";
import { sortMailboxes } from "@/lib/mail/mail-helpers";
import { MailFiltersState } from "../MailFiltersState";
import { IconButton } from "./MailboxesSettingsContent";

const MAILING_LIST_OPTIONS = [
  { value: "none", label: "Doesn’t matter" },
  { value: "any", label: "Any mailing list" },
  { value: "one", label: "One mailing list" },
] as const;

function confirmDelete(title: string, onConfirm: () => void) {
  Alert.alert("Delete this rule?", `${title}. New mail is no longer sorted by it.`, [
    { text: "Keep rule", style: "cancel" },
    { text: "Delete rule", style: "destructive", onPress: onConfirm },
  ]);
}

export function MailRulesSettingsContent() {
  const controller = useMailFilters();
  const navigate = useSettingsNavigator();
  const { save } = controller;
  return (
    <SettingsPage title="Rules">
      <MailFiltersState controller={controller}>
        {(filters) => {
          const full = filters.rules.length >= MAIL_RULES_MAX;
          return (
            <SheetScroll>
              {filters.rules.length > 0 ? (
                <SheetSection title="Runs from top to bottom">
                  <SheetGroup>
                    {filters.rules.map((entry, index) => (
                      <MailRuleRow
                        key={entry.id}
                        entry={entry}
                        index={index}
                        filters={filters}
                        save={save}
                        onEdit={() => navigate(`${EDIT_RULE_PREFIX}${entry.id}`)}
                      />
                    ))}
                  </SheetGroup>
                </SheetSection>
              ) : (
                <SheetMessage text={`No rules yet. ${MAIL_RULES_DESCRIPTION}`} />
              )}
              <SheetButton
                label="New rule"
                icon="plus"
                variant="secondary"
                disabled={full}
                onPress={() => navigate(NEW_RULE_PAGE)}
              />
              {full ? <SheetMessage text={`You can keep up to ${MAIL_RULES_MAX} rules.`} /> : null}
              <SheetMessage text={`${MAIL_RULES_ORDER_NOTICE}\n\n${MAIL_RULES_SERVER_NOTICE}`} />
            </SheetScroll>
          );
        }}
      </MailFiltersState>
    </SettingsPage>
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
  onEdit: () => void;
}) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const { id, enabled, rule, foreign } = entry;
  const title = rule ? mailRuleTitle(rule) : FOREIGN_MAIL_RULE_TITLE;
  const summary = rule ? mailRuleSummary(rule, filters.folders) : FOREIGN_MAIL_RULE_SUMMARY;
  const note = mailRuleNote(entry, filters);
  const name = `rule ${index + 1}`;
  const move = (by: 1 | -1) => save({ type: "moveRule", id, to: index + by });

  return (
    <View>
      <SheetItem
        wrap
        leading={<Text style={styles.number}>{index + 1}</Text>}
        label={title}
        detail={note ? `${summary}\n${note}` : summary}
        chevron={rule !== null}
        onPress={rule ? onEdit : undefined}
        accessibilityLabel={`Rule ${index + 1}, ${title}, ${summary}${note ? `. ${note}` : ""}`}
      />
      <View style={styles.actions}>
        {rule ? null : (
          <IconButton
            name="trash-2"
            label={`Delete ${name}`}
            onPress={() => confirmDelete(title, () => save({ type: "deleteRule", id, opened: foreign }))}
          />
        )}
        <IconButton name="chevron-up" disabled={index === 0} label={`Move ${name} up`} onPress={() => move(-1)} />
        <IconButton
          name="chevron-down"
          disabled={index === filters.rules.length - 1}
          label={`Move ${name} down`}
          onPress={() => move(1)}
        />
        <Pressable
          onPress={() => save({ type: "enableRule", id, enabled: !enabled })}
          style={styles.toggle}
          accessibilityRole="switch"
          accessibilityLabel={`Use ${name}`}
          accessibilityState={{ checked: enabled }}
        >
          <Switch value={enabled} />
        </Pressable>
      </View>
    </View>
  );
}

/** The rule as it was when its form opened; a new rule has none yet. */
type OpenedRule = { id: string; rule: MailRule } | null;

export function MailRulePage({ pageId }: { pageId: string }) {
  const ruleId = pageId.startsWith(EDIT_RULE_PREFIX) ? pageId.slice(EDIT_RULE_PREFIX.length) : null;
  const controller = useMailFilters();
  const { filters } = controller;
  // The form stays as it was opened: another device may change or delete the rule meanwhile.
  const [form, setForm] = useState<{ opened: OpenedRule } | null>(null);
  if (!form && filters && !filters.otherScript) {
    const rule = filters.rules.find(({ id }) => id === ruleId)?.rule;
    if (!ruleId) setForm({ opened: null });
    else if (rule) setForm({ opened: { id: ruleId, rule } });
  }
  return (
    <SheetSubPage title={ruleId ? "Edit rule" : "New rule"} backLabel="Back to rules">
      {form ? (
        <MailRuleFormView
          opened={form.opened}
          folders={sortMailboxes(filters?.folders ?? [])}
          controller={controller}
        />
      ) : (
        <MailFiltersState controller={controller}>
          {() => <SheetCenteredState message="This rule was deleted." />}
        </MailFiltersState>
      )}
    </SheetSubPage>
  );
}

function MailRuleFormView({
  opened,
  folders,
  controller,
}: {
  opened: OpenedRule;
  folders: MailFilters["folders"];
  controller: MailFiltersController;
}) {
  const { save, saving } = controller;
  const back = useSettingsBack();
  const [form, setForm] = useState(opened ? mailRuleToForm(opened.rule) : EMPTY_MAIL_RULE_FORM);
  const [submitted, setSubmitted] = useState(false);
  const errors: MailRuleFormErrors = submitted ? parseMailRuleForm(form, folders).errors : {};
  const patch = (next: Partial<MailRuleForm>) => setForm((current) => ({ ...current, ...next }));
  const textField = (field: "from" | "to" | "listId", label: string, placeholder: string) => (
    <>
      <SheetGroup>
        <SheetTextField
          value={form[field]}
          onChangeText={(text) => patch({ [field]: text })}
          placeholder={placeholder}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={label}
        />
      </SheetGroup>
      {errors[field] ? <SheetMessage tone="destructive" text={errors[field]} /> : null}
    </>
  );

  // A save can be answered after the user left this page; going back then would close another one.
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const submit = () => {
    setSubmitted(true);
    const { rule } = parseMailRuleForm(form, folders);
    if (!rule) return;
    save(
      opened
        ? { type: "saveRule", id: opened.id, rule, opened: opened.rule }
        : { type: "saveRule", id: null, rule },
      () => {
        if (onScreen.current) back();
      },
    );
  };

  return (
    <SheetScroll>
      <SheetMessage text="A rule runs when new mail fits everything you fill in." />
      <SheetSection title="From" footer={errors.from ? undefined : "Addresses or domains, with commas between several."}>
        {textField("from", "From", "orders@example.com, example.org")}
      </SheetSection>
      <SheetSection title="Sent to" footer={errors.to ? undefined : "Your address with a tag works too, or an address a list sends to."}>
        {textField("to", "Sent to", "you+receipts@example.com")}
      </SheetSection>
      <SheetSection title="Mailing list">
        <SheetGroup>
          {MAILING_LIST_OPTIONS.map((option) => (
            <SheetItem
              key={option.value}
              label={option.label}
              checked={form.mailingList === option.value}
              onPress={() => patch({ mailingList: option.value })}
              accessibilityRole="radio"
              accessibilityState={{ checked: form.mailingList === option.value }}
            />
          ))}
        </SheetGroup>
      </SheetSection>
      {form.mailingList === "one" ? (
        <SheetSection title="List-ID" footer={errors.listId ? undefined : "The name a list puts in the List-ID header of its mail."}>
          {textField("listId", "List-ID", "news.example.com")}
        </SheetSection>
      ) : null}
      <SheetMessage text={MAIL_RULES_SERVER_NOTICE} />
      <SheetGroup>
        <SheetSwitchItem
          label="Mark as read"
          detail="No notification is sent for mail that arrives read"
          value={form.markRead}
          onValueChange={(markRead) => patch({ markRead })}
        />
      </SheetGroup>
      <SheetSection title="Move to">
        <SheetGroup>
          {[{ id: null, label: "Don’t move" }, ...mailRuleFolders(folders, form.moveTo)].map(({ id, label }) => (
            <SheetItem
              key={id ?? "none"}
              label={label}
              checked={form.moveTo === id}
              onPress={() => patch({ moveTo: id })}
              accessibilityRole="radio"
              accessibilityState={{ checked: form.moveTo === id }}
            />
          ))}
        </SheetGroup>
        {errors.moveTo ? <SheetMessage tone="destructive" text={errors.moveTo} /> : null}
      </SheetSection>
      {errors.form ? <SheetMessage tone="destructive" text={errors.form} /> : null}
      <SheetButton label="Save rule" pending={saving} onPress={submit} />
      {opened ? (
        <SheetButton
          label="Delete rule"
          variant="destructive"
          disabled={saving}
          onPress={() =>
            confirmDelete(mailRuleTitle(opened.rule), () => {
              back();
              save({ type: "deleteRule", id: opened.id, opened: opened.rule });
            })
          }
        />
      ) : null}
    </SheetScroll>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    number: {
      width: theme.spacing["6"],
      textAlign: "center",
      fontVariant: ["tabular-nums"],
      fontSize: theme.typography.fontSize.sm.size,
      color: theme.colors.mutedForeground,
    },
    actions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-end",
      gap: theme.spacing["2"],
      paddingRight: theme.spacing["3"],
      paddingBottom: theme.spacing["1"],
    },
    toggle: {
      minWidth: 44,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
    },
  });
}
