import { useState, type Ref } from "react";
import type { TextInputInstance } from "react-native";
import type { Feather } from "@expo/vector-icons";
import {
  MAIL_FILTER_SECTION_TITLES,
  describeMailSearchFilters,
  getMailFilterOptions,
  groupMailFilterOptions,
  removeMailActiveFilter,
  type MailActiveFilter,
  type MailFilterIcon,
  type MailFilterOption,
  type MailSearchContext,
  type MailSearchFilters,
} from "@workspace/calendar-core";
import { useRecentContacts } from "@workspace/native-core/hooks/use-recent-contacts";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { SheetSubPage } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetGroup,
  SheetItem,
  SheetScroll,
  SheetSearchField,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";

const FILTER_ICONS: Record<MailFilterIcon, keyof typeof Feather.glyphMap> = {
  person: "user",
  recipient: "at-sign",
  words: "type",
  attachment: "paperclip",
  unread: "mail",
  read: "check-circle",
  starred: "star",
  date: "calendar",
  folder: "folder",
  label: "tag",
  size: "hard-drive",
};
const AVATAR_SIZE = 24;

type FilterContext = {
  filters: MailSearchFilters;
  onFiltersChange: (filters: MailSearchFilters) => void;
  accountEmail?: string | null;
  timezone?: string;
};

function useActiveFilters({ filters, accountEmail, timezone }: FilterContext, now: Date): MailActiveFilter[] {
  const { contacts } = useRecentContacts();
  return describeMailSearchFilters(filters, { now, timezone, accountEmail, contacts });
}

function ActiveFilterRows({ active, context }: { active: MailActiveFilter[]; context: FilterContext }) {
  return active.map((filter) => (
    <SheetItem
      key={filter.key}
      icon={FILTER_ICONS[filter.icon]}
      label={filter.label}
      accessory="x"
      onPress={() => context.onFiltersChange(removeMailActiveFilter(context.filters, filter))}
      accessibilityLabel={`Remove ${filter.label}`}
    />
  ));
}

export function MailSearchFilterSection({
  issues,
  onAddFilter,
  ...context
}: FilterContext & { issues: string[]; onAddFilter: () => void }) {
  const [now] = useState(() => new Date());
  const active = useActiveFilters(context, now);
  return (
    <SheetSection title="Filters" footer={issues.join(" ") || undefined}>
      <SheetGroup>
        <ActiveFilterRows active={active} context={context} />
        <SheetItem icon="sliders" label="Add filter" chevron onPress={onAddFilter} testID="mail-search-add-filter" />
      </SheetGroup>
    </SheetSection>
  );
}

export function MailFilterPage({
  inputRef,
  searchContext,
  currentMailboxId,
  ...context
}: FilterContext & {
  inputRef: Ref<TextInputInstance>;
  searchContext: MailSearchContext;
  currentMailboxId: string | null;
}) {
  const [query, setQuery] = useState("");
  const [now] = useState(() => new Date());
  const active = useActiveFilters(context, now);
  const { suggestions: people } = useRecentContacts({
    query,
    excludeEmails: context.accountEmail ? [context.accountEmail] : undefined,
  });
  const options = getMailFilterOptions({
    query,
    filters: context.filters,
    context: searchContext,
    people: query.trim() ? people : [],
    accountEmail: context.accountEmail,
    currentMailboxId,
    now,
    timezone: context.timezone,
  });

  const add = (option: MailFilterOption) => {
    context.onFiltersChange({ ...context.filters, conditions: [...context.filters.conditions, option.condition] });
    setQuery("");
  };

  return (
    <SheetSubPage title="Filters" backLabel="Back to search">
      <SheetScroll>
        <SheetSearchField
          inputRef={inputRef}
          value={query}
          onChangeText={setQuery}
          placeholder="Filter by person, folder, date…"
          accessibilityLabel="Filter by"
          testID="mail-filter-input"
        />
        {active.length > 0 ? (
          <SheetSection title="On">
            <SheetGroup>
              <ActiveFilterRows active={active} context={context} />
            </SheetGroup>
          </SheetSection>
        ) : null}
        {groupMailFilterOptions(options).map((group) => (
          <SheetSection key={group.section} title={MAIL_FILTER_SECTION_TITLES[group.section]}>
            <SheetGroup>
              {group.entries.map(({ option }) => (
                <SheetItem
                  key={option.id}
                  icon={option.email ? undefined : FILTER_ICONS[option.icon]}
                  leading={option.email ? <IdentityAvatar email={option.email} size={AVATAR_SIZE} /> : undefined}
                  label={option.label}
                  accessory="plus"
                  onPress={() => add(option)}
                  accessibilityLabel={`Add ${option.label}`}
                />
              ))}
            </SheetGroup>
          </SheetSection>
        ))}
      </SheetScroll>
    </SheetSubPage>
  );
}
