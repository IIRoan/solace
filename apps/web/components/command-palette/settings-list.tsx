import { useId, type ComponentType, type ReactNode, type Ref } from "react";
import { ChevronRight, Search } from "lucide-react";
import { LogoMark } from "@workspace/ui/components/layout";
import { cn } from "@workspace/ui/lib/utils";

import type { PaletteListItem, UseCommandPaletteListResult } from "@/hooks/use-command-palette-list";
import { resolveAvatarUrl } from "@/lib/profile-picture";
import { AccountAvatar } from "./account-settings-shared";
import { PALETTE_BESIDE_FIELD_CLASS, PALETTE_VIEW_STYLE } from "./palette-styles";
import { PaletteEmptyState } from "./palette-ui";

export type SettingsSidebarUser = {
  name?: string | null;
  email?: string | null;
  image?: string | null;
  onProfileClick?: () => void;
};

function SidebarNavRow({
  icon: Icon,
  isSelected,
  label,
  badge,
  onClick,
  onDoubleClick,
  optionId,
  index,
  mobile = false,
}: {
  icon: ComponentType<{ className?: string }>;
  isSelected: boolean;
  label: string;
  badge?: string | number;
  onClick: () => void;
  onDoubleClick?: () => void;
  optionId: string;
  index: number;
  mobile?: boolean;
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
      onDoubleClick={onDoubleClick}
      className={cn(
        "group flex w-full cursor-pointer items-center text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        mobile
          ? "min-h-11 gap-3 rounded-[10px] px-1 text-[15px] text-foreground hover:bg-hover"
          : "h-[31px] gap-2.5 rounded-[8px] px-2.5 text-[13.5px] text-foreground",
        !mobile && (isSelected ? "bg-hover font-medium" : "hover:bg-hover/65"),
      )}
    >
      <Icon
        className={cn(
          "size-4 shrink-0 transition-colors",
          !mobile && isSelected ? "text-foreground" : "text-muted-foreground",
        )}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge !== undefined && badge !== null && badge !== "" ? (
        <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground">
          {badge}
        </span>
      ) : null}
      {mobile ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
      ) : null}
    </button>
  );
}

function SidebarUserHeader({
  user,
  mobile = false,
}: {
  user: SettingsSidebarUser;
  mobile?: boolean;
}) {
  const displayName = user.name?.trim() || user.email?.trim() || "Solace account";
  const displayEmail = user.email?.trim() || null;
  const content = (
    <>
      <AccountAvatar
        name={user.name}
        email={user.email}
        imageUrl={resolveAvatarUrl(user.image)}
        size="md"
      />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] leading-[1.3] font-semibold text-foreground">
          {displayName}
        </span>
        {displayEmail && displayEmail !== displayName ? (
          <span className="block truncate text-[12.5px] leading-[1.3] text-muted-foreground">
            {displayEmail}
          </span>
        ) : null}
      </span>
    </>
  );

  if (user.onProfileClick) {
    return (
      <button
        type="button"
        onClick={user.onProfileClick}
        className={cn(
          "flex w-full cursor-pointer items-center gap-[11px] rounded-[10px] outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring",
          mobile ? "mt-3.5 p-0" : "-mx-2 w-[calc(100%+1rem)] px-2 py-1.5",
        )}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={cn(
        "flex items-center gap-[11px] rounded-[10px]",
        mobile ? "mt-3.5" : "-mx-2 px-2 py-1.5",
      )}
    >
      {content}
    </div>
  );
}

export type SettingsListSection<T extends PaletteListItem> = { label?: string; items: T[] };

/** Design 04 settings sidebar on desktop (`beside`) and clean root list on mobile. */
export function CommandPaletteSettingsList<T extends PaletteListItem>({
  list,
  listRef,
  inputRef,
  sections,
  beside = false,
  user,
  topBar,
  onDone,
}: {
  list: UseCommandPaletteListResult<T>;
  /** The hook result's refs, passed on their own so the compiler reads the list as data rather than a ref. */
  listRef: Ref<HTMLDivElement>;
  inputRef: Ref<HTMLInputElement>;
  /** Groups of the list's items, in list order. */
  sections?: SettingsListSection<T>[];
  beside?: boolean;
  /** User identity rendered at the top of the sidebar (name, email, avatar). */
  user?: SettingsSidebarUser;
  /** Optional header bar above the profile row (e.g. Back to Calendar on /settings). */
  topBar?: ReactNode;
  /** Mobile Done action when rendered in a full-screen or drawer shell. */
  onDone?: () => void;
}) {
  const idPrefix = useId();
  const listboxId = `${idPrefix}-listbox`;
  const groups = list.query.trim() || !sections ? [{ items: list.items }] : sections;
  const optionId = (index: number) => `${idPrefix}-option-${index}`;

  return (
    <div
      className={
        beside
          ? "flex h-full min-h-0 flex-col pt-6 pr-5 pb-5 pl-6"
          : "flex min-h-0 flex-1 flex-col bg-background px-[18px] pt-3 pb-4"
      }
      style={beside ? undefined : PALETTE_VIEW_STYLE}
    >
      {topBar ? <div className="mb-3 shrink-0">{topBar}</div> : null}

      {!beside && !topBar ? (
        <div className="flex h-10 shrink-0 items-center justify-between">
          <LogoMark className="size-5" label="Solace" />
          {onDone ? (
            <button
              type="button"
              onClick={onDone}
              className="cursor-pointer rounded-md px-1 py-1 text-[15px] font-medium text-accent outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Done
            </button>
          ) : null}
        </div>
      ) : null}

      {!beside ? (
        <h2 className="mt-1 shrink-0 text-[30px] leading-[1.1] font-[650] tracking-[-0.035em] text-foreground">
          Settings
        </h2>
      ) : !user ? (
        <h2 className="shrink-0 text-[20px] leading-tight font-[650] tracking-[-0.03em] text-foreground">
          Settings
        </h2>
      ) : null}

      {user ? <SidebarUserHeader user={user} mobile={!beside} /> : null}

      <div
        className={cn(
          beside
            ? `${PALETTE_BESIDE_FIELD_CLASS} mt-[18px]`
            : "mt-4 flex h-10 shrink-0 items-center gap-2.5 rounded-[10px] bg-muted px-3 text-muted-foreground ring-1 ring-inset ring-border/70",
        )}
      >
        <Search aria-hidden className="size-3.5 shrink-0" />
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
          placeholder="Search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck="false"
          className={cn(
            "h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-foreground shadow-none outline-none placeholder:text-muted-foreground focus:ring-0 focus-visible:outline-none",
            beside ? "text-[13px]" : "text-[15px]",
          )}
        />
      </div>

      {list.items.length === 0 ? (
        <PaletteEmptyState>No settings match “{list.query.trim()}”</PaletteEmptyState>
      ) : null}

      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label="Settings"
        tabIndex={-1}
        onKeyDown={list.onListKeyDown}
        className={cn(
          "mt-1 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain focus-visible:outline-none [scrollbar-width:thin]",
          beside ? "pr-0.5 pb-2" : "pb-4",
        )}
      >
        {groups.map((section, position) => (
          <section
            key={section.label ?? position}
            role="group"
            aria-label={section.label}
            className={cn(
              "flex flex-col",
              beside ? "mt-[18px] first:mt-3" : "mt-4 first:mt-3",
            )}
          >
            {section.label ? (
              <div
                className={cn(
                  "mb-1 text-[12px] font-semibold text-muted-foreground",
                  beside ? "px-2.5" : "px-1",
                )}
              >
                {section.label}
              </div>
            ) : null}
            <div className={cn("flex flex-col", beside ? "gap-1" : "gap-0.5")}>
              {section.items.map((item) => {
                const index = list.items.indexOf(item);
                const isSelected = index === list.selectedIndex;
                return (
                  <SidebarNavRow
                    key={item.id}
                    optionId={optionId(index)}
                    index={index}
                    isSelected={isSelected}
                    icon={item.icon}
                    label={item.label}
                    badge={item.badge}
                    mobile={!beside}
                    onClick={() => (beside ? list.highlight(index) : list.selectItem(item))}
                    onDoubleClick={beside ? () => list.selectItem(item) : undefined}
                  />
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
