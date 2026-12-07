import { useId, type ComponentType, type Ref } from "react";
import { ChevronRight, Search } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";

import type { PaletteListItem, UseCommandPaletteListResult } from "@/hooks/use-command-palette-list";
import { PALETTE_BESIDE_FIELD_CLASS, PALETTE_VIEW_STYLE } from "./palette-styles";
import { PaletteEmptyState, PaletteNavRow, PaletteSection } from "./palette-ui";

function SettingsRow({
  description,
  icon: Icon,
  isSelected,
  label,
  onClick,
  optionId,
  index,
}: {
  description: string;
  icon: ComponentType<{ className?: string }>;
  isSelected: boolean;
  label: string;
  onClick: () => void;
  optionId: string;
  index: number;
}) {
  return (
    <button
      id={optionId}
      role="option"
      aria-selected={isSelected}
      tabIndex={-1}
      data-index={index}
      type="button"
      onClick={onClick}
      className={cn(
        "group flex min-h-[44px] w-full items-center gap-3 rounded-md p-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring sm:py-1.5",
        isSelected ? "bg-hover/50" : "hover:bg-hover/50",
      )}
    >
      <div className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        <Icon className="h-[18px] w-[18px] text-muted-foreground sm:h-4 sm:w-4" />
      </div>
      <span className="flex-1 truncate text-[15px] leading-[130%]">{label}</span>
      <span className="hidden text-[13px] leading-[130%] text-muted-foreground sm:block">{description}</span>
      <ChevronRight
        className={cn(
          "size-4 shrink-0 text-muted-foreground/40 transition-opacity",
          isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
      />
    </button>
  );
}

export type SettingsListSection<T extends PaletteListItem> = { label?: string; items: T[] };

/** A settings menu: a search field over its pages, walked with the arrow keys; beside a sheet, a click shows a page and a double click enters it. */
export function CommandPaletteSettingsList<T extends PaletteListItem>({
  list,
  listRef,
  inputRef,
  sections,
  beside = false,
}: {
  list: UseCommandPaletteListResult<T>;
  /** The hook result's refs, passed on their own so the compiler reads the list as data rather than a ref. */
  listRef: Ref<HTMLDivElement>;
  inputRef: Ref<HTMLInputElement>;
  /** Groups of the list's items, in list order. */
  sections?: SettingsListSection<T>[];
  beside?: boolean;
}) {
  const idPrefix = useId();
  const listboxId = `${idPrefix}-listbox`;
  const groups = list.query.trim() || !sections ? [{ items: list.items }] : sections;
  const optionId = (index: number) => `${idPrefix}-option-${index}`;

  return (
    <div className={beside ? "flex h-full min-h-0 flex-col" : "flex flex-col"} style={beside ? undefined : PALETTE_VIEW_STYLE}>
      <h2 className={cn("shrink-0 font-semibold text-foreground", beside ? "px-3 pt-2 pb-4 text-[21px]" : "px-4 pt-4 pb-2 text-lg")}>
        Settings
      </h2>
      <div className={cn(beside ? `${PALETTE_BESIDE_FIELD_CLASS} mx-1 mb-3` : "mx-2 mb-2 flex h-11 shrink-0 items-center gap-3 rounded-xl bg-muted px-3 text-muted-foreground")}>
        <Search aria-hidden className="size-4 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search settings"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={list.highlighted ? optionId(list.selectedIndex) : undefined}
          value={list.query}
          onChange={(event) => list.search(event.target.value)}
          onKeyDown={list.onListKeyDown}
          placeholder="Search settings"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck="false"
          className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[15px] text-foreground shadow-none outline-none placeholder:text-muted-foreground focus:ring-0 focus-visible:outline-none"
        />
      </div>
      {list.items.length === 0 ? <PaletteEmptyState>No settings match “{list.query.trim()}”</PaletteEmptyState> : null}
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label="Settings"
        tabIndex={-1}
        onKeyDown={list.onListKeyDown}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain focus-visible:outline-none",
          beside ? "px-1 py-1 [scrollbar-width:thin]" : "px-2 pb-2",
        )}
      >
        {groups.map((section, position) => (
          <PaletteSection key={section.label ?? position} label={section.label} role="group">
            {section.items.map((item) => {
              const index = list.items.indexOf(item);
              const isSelected = index === list.selectedIndex;
              return beside ? (
                <PaletteNavRow
                  key={item.id}
                  optionId={optionId(index)}
                  index={index}
                  isSelected={isSelected}
                  icon={item.icon}
                  label={item.label}
                  description={item.description}
                  trailing={null}
                  onClick={() => list.highlight(index)}
                  onDoubleClick={() => list.selectItem(item)}
                />
              ) : (
                <SettingsRow
                  key={item.id}
                  optionId={optionId(index)}
                  index={index}
                  isSelected={isSelected}
                  icon={item.icon}
                  label={item.label}
                  description={item.description}
                  onClick={() => list.selectItem(item)}
                />
              );
            })}
          </PaletteSection>
        ))}
      </div>
    </div>
  );
}
