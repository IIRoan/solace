import type {
  ComponentProps,
  ComponentType,
  CSSProperties,
  ReactNode,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleX,
  Loader2,
  Lock,
  Search,
} from "lucide-react";

import { cn } from "@workspace/ui/lib/utils";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/ui/select";

import { usePaletteBesideSheet } from "./palette-beside-context";
import {
  PALETTE_COMPACT_SELECT_CLASS,
  PALETTE_INPUT_CLASS,
  PALETTE_ROW_CLASS,
  PALETTE_SELECT_CONTENT_CLASS,
  PALETTE_SELECT_ITEM_CLASS,
  PALETTE_STATIC_ROW_CLASS,
  PALETTE_VIEW_STYLE,
} from "./palette-styles";

export function PaletteViewHeader({
  title,
  subtitle,
  onBack,
  backLabel,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onBack: () => void;
  backLabel?: string;
  actions?: ReactNode;
}) {
  const beside = usePaletteBesideSheet();
  if (beside) {
    return (
      <div className="mx-auto w-full max-w-[760px] shrink-0">
        {/* Local editors do not enter navigation history, so their parent label also enables Back. */}
        {beside.nested || Boolean(backLabel) ? (
          <button
            type="button"
            onClick={onBack}
            aria-label={backLabel ? `Back to ${backLabel}` : "Back"}
            className="mb-1.5 -ml-1.5 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-[8px] pr-2 pl-1 text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeft className="size-4" strokeWidth={1.85} />
            <span>{backLabel ?? "Back"}</span>
          </button>
        ) : null}
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[26px] leading-[1.2] font-[650] tracking-[-0.035em] text-foreground text-balance">
              {title}
            </h2>
            {subtitle ? (
              <p className="mt-1 max-w-[560px] text-[13.5px] leading-[1.45] text-muted-foreground text-pretty">
                {subtitle}
              </p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex shrink-0 items-center gap-1 pt-0.5">{actions}</div>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className="shrink-0 px-5 pt-4 pb-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel ? `Back to ${backLabel}` : "Back"}
          className="-ml-2 inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-[8px] pr-2.5 pl-1 text-[14px] font-medium text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" strokeWidth={2} />
          <span>{backLabel ?? "Settings"}</span>
        </button>
        {actions ? (
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        ) : null}
      </div>
      <h2 className="mt-1 text-[24px] leading-[1.2] font-[650] tracking-[-0.035em] text-foreground text-balance">
        {title}
      </h2>
      {subtitle ? (
        <p className="mt-1 text-[13.5px] leading-[1.45] text-muted-foreground text-pretty">
          {subtitle}
        </p>
      ) : null}
    </div>
  );
}

/** Quiet single-sentence encryption notice shown at the bottom of settings pages. */
export function PalettePrivacyFooter() {
  return (
    <p className="mt-8 flex items-center gap-2 text-[12.5px] text-muted-foreground">
      <Lock className="size-3.5 shrink-0" aria-hidden="true" />
      <span>Settings are encrypted on this device before they&rsquo;re saved.</span>
    </p>
  );
}

/** Header plus a scrollable body with Design 04's raised-sheet proportions. */
export function PaletteView({
  title,
  subtitle,
  onBack,
  backLabel,
  actions,
  toolbar,
  footer,
  showPrivacyFooter = false,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onBack: () => void;
  backLabel?: string;
  actions?: ReactNode;
  /** Stays above the scrolling body, like a page's own search field. */
  toolbar?: ReactNode;
  footer?: ReactNode;
  showPrivacyFooter?: boolean;
  children: ReactNode;
}) {
  const beside = usePaletteBesideSheet();
  return (
    <div
      className={cn("flex flex-col", beside ? "h-full min-h-0" : "min-h-0 flex-1 bg-card")}
      style={PALETTE_VIEW_STYLE}
    >
      {beside ? (
        <>
          <div className="shrink-0 px-8 pt-7 pb-1 lg:px-14 lg:pt-[30px]">
            <PaletteViewHeader
              title={title}
              subtitle={subtitle}
              onBack={onBack}
              backLabel={backLabel}
              actions={actions}
            />
          </div>
          {toolbar ? (
            <div className="shrink-0 px-8 pt-3 lg:px-14">
              <div className="mx-auto w-full max-w-[760px]">{toolbar}</div>
            </div>
          ) : null}
          <div
            data-slot="palette-body"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-8 pt-1 pb-10 [scrollbar-width:thin] lg:px-14"
          >
            <div className="mx-auto w-full max-w-[760px]">
              {children}
              {showPrivacyFooter ? <PalettePrivacyFooter /> : null}
            </div>
          </div>
        </>
      ) : (
        <>
          <PaletteViewHeader
            title={title}
            subtitle={subtitle}
            onBack={onBack}
            backLabel={backLabel}
            actions={actions}
          />
          {toolbar ? <div className="shrink-0 px-5 pt-2">{toolbar}</div> : null}
          <div
            data-slot="palette-body"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-6"
          >
            {children}
            {showPrivacyFooter ? <PalettePrivacyFooter /> : null}
          </div>
        </>
      )}
      {footer ? (
        <div
          data-slot="palette-footer"
          className={
            beside
              ? "shrink-0 px-8 pt-3 pb-6 lg:px-14"
              : "shrink-0 bg-card px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          }
        >
          <div className={beside ? "mx-auto w-full max-w-[760px]" : undefined}>
            {footer}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A page's own search field. */
export function PaletteSearchField({
  value,
  onChange,
  label,
  placeholder,
  onKeyDown,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  onKeyDown?: ComponentProps<"input">["onKeyDown"];
}) {
  return (
    <div className="mb-2 flex h-9 shrink-0 items-center gap-2.5 rounded-[10px] bg-muted px-3 text-muted-foreground ring-1 ring-inset ring-border/70">
      <Search className="size-4 shrink-0" />
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck="false"
        className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[14px] text-foreground shadow-none outline-none placeholder:text-muted-foreground focus:ring-0 focus-visible:outline-none"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="-mr-1.5 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CircleX className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

export function PaletteSection({
  label,
  role,
  children,
  className,
}: {
  label?: ReactNode;
  /** "group" when the section sits inside a listbox. */
  role?: "group";
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      role={role}
      aria-label={typeof label === "string" ? label : undefined}
      className={cn(
        role === "group"
          ? "flex flex-col gap-1 pb-2 last:pb-0"
          : "mt-[26px] first:mt-5 flex flex-col",
        className,
      )}
    >
      {label ? (
        <PaletteSectionLabel
          className={role === "group" ? "px-2.5 pt-2 pb-1 text-[12px]" : undefined}
        >
          {label}
        </PaletteSectionLabel>
      ) : null}
      {children}
    </section>
  );
}

export function PaletteSectionLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mb-0.5 text-[12.5px] font-semibold text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PaletteIconBox({
  children,
  boxed = false,
}: {
  children: ReactNode;
  boxed?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center text-muted-foreground",
        boxed ? "size-9 rounded-[10px] bg-muted text-foreground ring-1 ring-inset ring-border/70" : "size-5",
      )}
    >
      {children}
    </span>
  );
}

/** Spacious non-clickable row for controls like segmented pickers, selects, and inline action buttons. */
export function PaletteSettingRow({
  icon: Icon,
  boxedIcon = false,
  leading,
  label,
  description,
  children,
  className,
}: {
  icon?: ComponentType<{ className?: string }>;
  boxedIcon?: boolean;
  leading?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        PALETTE_STATIC_ROW_CLASS,
        "flex-wrap gap-y-2 sm:flex-nowrap",
        className,
      )}
    >
      {Icon ? (
        <PaletteIconBox boxed={boxedIcon}>
          <Icon className="size-4" />
        </PaletteIconBox>
      ) : leading ? (
        leading
      ) : null}
      <div className="min-w-[180px] flex-1">
        <div className="text-[14px] leading-[1.35] font-medium text-foreground">
          {label}
        </div>
        {description ? (
          <div className="mt-0.5 text-[13px] leading-[1.35] text-muted-foreground">
            {description}
          </div>
        ) : null}
      </div>
      {children ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Segmented control matching Solace's warm tactile token system. */
export function PaletteSegmentedControl<T extends string>({
  label,
  value,
  options,
  onValueChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onValueChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-1 rounded-[10px] bg-muted p-[3px] ring-1 ring-inset ring-border/60 dark:bg-background/65"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "cursor-pointer whitespace-nowrap rounded-[7px] px-2.5 py-1 text-[13px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:min-h-8",
              active
                ? "bg-card text-foreground shadow-[var(--shadow-border)] dark:bg-muted dark:ring-1 dark:ring-inset dark:ring-border"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Seven circular day toggles (M T W T F S S) with accessible full-day names. */
export function PaletteDayChips({
  days,
  selected,
  onToggle,
}: {
  days: readonly { value: number; label: string; short: string }[];
  selected: readonly number[];
  onToggle: (dayValue: number) => void;
}) {
  return (
    <div className="inline-flex items-center gap-1" role="group" aria-label="Working days">
      {days.map((day) => {
        const active = selected.includes(day.value);
        return (
          <button
            key={day.value}
            type="button"
            aria-label={day.label}
            aria-pressed={active}
            onClick={() => onToggle(day.value)}
            className={cn(
              "flex size-7 cursor-pointer items-center justify-center rounded-full text-[12px] font-semibold outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring max-md:size-9",
              active
                ? "bg-accent text-accent-foreground"
                : "bg-muted text-muted-foreground ring-1 ring-inset ring-border/70 hover:bg-foreground/[0.08] hover:text-foreground dark:hover:bg-foreground/[0.12]",
            )}
          >
            {day.short}
          </button>
        );
      })}
    </div>
  );
}

export function PaletteNavRow({
  icon: Icon,
  iconColor,
  boxedIcon = false,
  leading,
  label,
  description,
  value,
  trailing,
  onClick,
  onDoubleClick,
  disabled,
  muted = false,
  index,
  isSelected = false,
  checked,
  optionId,
}: {
  icon?: ComponentType<{ className?: string; style?: CSSProperties }>;
  iconColor?: string;
  boxedIcon?: boolean;
  leading?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  /** Quiet right-aligned value shown beside the trailing chevron (e.g. "2 passkeys", "3 templates"). */
  value?: ReactNode;
  trailing?: ReactNode;
  onClick: () => void;
  onDoubleClick?: () => void;
  disabled?: boolean;
  muted?: boolean;
  index?: number;
  isSelected?: boolean;
  /** Set on option rows, so assistive tech hears which option is on and not only sees the check. */
  checked?: boolean;
  /** Set when the row is a listbox option driven by a combobox's aria-activedescendant. */
  optionId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      disabled={disabled}
      data-index={index}
      id={optionId}
      role={optionId ? "option" : undefined}
      aria-selected={optionId ? isSelected : undefined}
      tabIndex={optionId ? -1 : undefined}
      aria-current={!optionId && isSelected ? "true" : undefined}
      aria-pressed={checked}
      className={cn(PALETTE_ROW_CLASS, "group", isSelected && "bg-hover")}
    >
      {Icon ? (
        <PaletteIconBox boxed={boxedIcon}>
          <Icon
            className="size-4"
            style={iconColor ? { color: iconColor } : undefined}
          />
        </PaletteIconBox>
      ) : leading ? (
        <PaletteIconBox>{leading}</PaletteIconBox>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "truncate text-[14px] leading-[1.35] font-medium",
            muted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {label}
        </span>
        {description ? (
          <span className="mt-0.5 truncate text-[13px] leading-[1.35] text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
      {value !== undefined && value !== null ? (
        <span className="shrink-0 text-[13.5px] tabular-nums text-muted-foreground">
          {value}
        </span>
      ) : null}
      {checked !== undefined ? (
        checked && <Check className="size-4 shrink-0 text-accent" />
      ) : trailing === undefined ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-muted-foreground" />
      ) : (
        trailing
      )}
    </button>
  );
}

export function PaletteField({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 py-2">
      <label
        htmlFor={htmlFor}
        className="text-[13px] font-medium text-muted-foreground"
      >
        {label}
      </label>
      {children}
      {hint ? (
        <p className="text-[13px] leading-[1.35] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Settings row with a compact control on the right. */
export function PaletteSelectRow({
  icon: Icon,
  label,
  description,
  children,
}: {
  icon?: ComponentType<{ className?: string }>;
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className={PALETTE_STATIC_ROW_CLASS}>
      {Icon ? (
        <PaletteIconBox>
          <Icon className="size-4" />
        </PaletteIconBox>
      ) : null}
      <div className="min-w-0 flex-1">
        <span className="block text-[14px] leading-[1.35] font-medium text-foreground">
          {label}
        </span>
        {description ? (
          <span className="mt-0.5 block text-[13px] leading-[1.35] text-muted-foreground">
            {description}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export type PaletteSelectOption<T extends string> = { value: T; label: string };

export function PaletteSelect<T extends string>({
  id,
  label,
  value,
  options,
  onValueChange,
  disabled,
  compact = false,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly PaletteSelectOption<T>[];
  onValueChange: (value: T) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const selectedOption = options.find((option) => option.value === value);
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(nextValue) => {
        const option = options.find((entry) => entry.value === nextValue);
        if (option) onValueChange(option.value);
      }}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        className={cn(
          compact
            ? `w-auto min-w-[120px] whitespace-nowrap ${PALETTE_COMPACT_SELECT_CLASS}`
            : PALETTE_INPUT_CLASS,
          "cursor-pointer",
        )}
      >
        <SelectValue>{selectedOption?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent
        sideOffset={4}
        collisionPadding={8}
        className={cn(
          "w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-1rem)]",
          PALETTE_SELECT_CONTENT_CLASS,
        )}
      >
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              className={PALETTE_SELECT_ITEM_CLASS}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

const BUTTON_VARIANT = {
  primary: "bg-accent text-accent-foreground hover:opacity-90",
  secondary:
    "bg-muted text-foreground ring-1 ring-inset ring-border hover:bg-foreground/[0.08] dark:hover:bg-foreground/[0.12]",
  ghost: "text-muted-foreground hover:bg-hover hover:text-foreground",
  destructive:
    "bg-destructive/12 text-destructive ring-1 ring-inset ring-destructive/25 hover:bg-destructive/20 dark:bg-destructive/16 dark:ring-destructive/35 dark:hover:bg-destructive/24",
} as const;

export function PaletteButton({
  variant = "secondary",
  loading = false,
  className,
  children,
  disabled,
  ...props
}: ComponentProps<"button"> & {
  variant?: keyof typeof BUTTON_VARIANT;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cn(
        "inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium outline-none transition-[background-color,opacity,color] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 md:h-[30px] md:min-h-[30px] md:min-w-8",
        BUTTON_VARIANT[variant],
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {children}
    </button>
  );
}

export function PaletteFormActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-3 pb-1">
      {children}
    </div>
  );
}

export function PaletteFieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="text-[13px] leading-[1.35] text-destructive">
      {message}
    </p>
  ) : null;
}

/** An edit form's own error, then Delete (when editing), Cancel and Save. */
export function PaletteFormFooter({
  formError,
  onCancel,
  onDelete,
}: {
  formError?: string;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  return (
    <>
      {formError ? (
        <p role="alert" className="text-[13px] leading-[1.35] text-destructive">
          {formError}
        </p>
      ) : null}
      <PaletteFormActions>
        {onDelete ? (
          <PaletteButton variant="destructive" className="mr-auto" onClick={onDelete}>
            Delete
          </PaletteButton>
        ) : null}
        <PaletteButton variant="ghost" onClick={onCancel}>
          Cancel
        </PaletteButton>
        <PaletteButton type="submit" variant="primary">
          Save
        </PaletteButton>
      </PaletteFormActions>
    </>
  );
}

export function PaletteEmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 py-8 text-center text-[13.5px] leading-[1.4] text-muted-foreground">
      {children}
    </div>
  );
}
