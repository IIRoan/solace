import type {
  ComponentProps,
  ComponentType,
  CSSProperties,
  ReactNode,
} from "react";
import { Check, ChevronLeft, ChevronRight, CircleX, Loader2, Search } from "lucide-react";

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
  PALETTE_INPUT_CLASS,
  PALETTE_ROW_CLASS,
  PALETTE_VIEW_STYLE,
} from "./palette-styles";

export function PaletteViewHeader({
  title,
  onBack,
  actions,
}: {
  title: ReactNode;
  onBack: () => void;
  actions?: ReactNode;
}) {
  const beside = usePaletteBesideSheet();
  if (beside) {
    return (
      <div className="flex shrink-0 items-center gap-1 px-7 pt-7 pb-3">
        {/* A first-level page has no way back: the list beside it is the way back. */}
        {beside.nested ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="-ml-3 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring md:size-9"
          >
            <ChevronLeft className="size-5" strokeWidth={2} />
          </button>
        ) : null}
        <h2 className="min-w-0 flex-1 truncate text-[26px] leading-tight font-semibold text-foreground">
          {title}
        </h2>
        {actions ? (
          <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex h-[52px] shrink-0 items-center gap-1.5 border-b border-border px-2.5">
      <button
        type="button"
        onClick={onBack}
        aria-label="Back"
        className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring md:size-8"
      >
        <ChevronLeft className="size-4" strokeWidth={2} />
      </button>
      <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-foreground">
        {title}
      </span>
      {actions ? (
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      ) : null}
    </div>
  );
}

/** Header plus a scrollable body with the palette's standard padding. */
export function PaletteView({
  title,
  onBack,
  actions,
  toolbar,
  footer,
  children,
}: {
  title: ReactNode;
  onBack: () => void;
  actions?: ReactNode;
  /** Stays above the scrolling body, like a page's own search field. */
  toolbar?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const beside = usePaletteBesideSheet();
  return (
    <div className="flex flex-col" style={PALETTE_VIEW_STYLE}>
      <PaletteViewHeader title={title} onBack={onBack} actions={actions} />
      {toolbar}
      <div
        data-slot="palette-body"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          beside ? "px-5 pb-6" : "p-1.5",
        )}
      >
        {children}
      </div>
      {footer ? (
        <div
          data-slot="palette-footer"
          className={
            beside
              ? "shrink-0 px-7 pt-3 pb-6"
              : "shrink-0 border-t border-border bg-popover p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          }
        >
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/** A page's own search: a filled field on the sheet, a row above the list in the popover. */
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
  const beside = usePaletteBesideSheet();
  return (
    <div
      className={cn(
        "flex h-11 shrink-0 items-center gap-3 px-4",
        beside ? "mx-7 mb-2 rounded-xl bg-muted" : "border-b border-border/50",
      )}
    >
      <Search className="size-4 shrink-0 text-muted-foreground" />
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
        className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[15px] text-foreground shadow-none outline-none placeholder:text-muted-foreground focus:ring-0 focus-visible:outline-none"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="-mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:size-8"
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
}: {
  label?: ReactNode;
  /** "group" when the section sits inside a listbox. */
  role?: "group";
  children: ReactNode;
}) {
  return (
    <section
      role={role}
      aria-label={typeof label === "string" ? label : undefined}
      className="flex flex-col gap-1 pb-2 last:pb-0"
    >
      {label ? <PaletteSectionLabel>{label}</PaletteSectionLabel> : null}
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
        "px-2 pt-2 pb-1 text-[13px] font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PaletteIconBox({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
      {children}
    </span>
  );
}

export function PaletteNavRow({
  icon: Icon,
  iconColor,
  leading,
  label,
  description,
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
  leading?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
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
      className={cn(PALETTE_ROW_CLASS, "group", isSelected && "bg-muted")}
    >
      {Icon ? (
        <PaletteIconBox>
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
            "truncate text-[15px] leading-[130%]",
            muted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {label}
        </span>
        {description ? (
          <span className="truncate text-[13px] leading-[130%] text-muted-foreground">
            {description}
          </span>
        ) : null}
      </span>
      {checked !== undefined ? (
        checked && <Check className="size-4 shrink-0 text-foreground" />
      ) : trailing === undefined ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-muted-foreground" />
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
    <div className="flex flex-col gap-1.5 p-2">
      <label
        htmlFor={htmlFor}
        className="text-[13px] font-medium text-muted-foreground"
      >
        {label}
      </label>
      {children}
      {hint ? (
        <p className="text-[13px] leading-[130%] text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Settings row with a compact control on the right, as in Calendar Defaults. */
export function PaletteSelectRow({
  icon: Icon,
  label,
  children,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 px-2 py-1.5 md:min-h-9">
      <PaletteIconBox>
        <Icon className="size-4" />
      </PaletteIconBox>
      <span className="min-w-0 flex-1 text-[15px] leading-[130%] text-foreground">
        {label}
      </span>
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
}: {
  id: string;
  label: string;
  value: T;
  options: readonly PaletteSelectOption<T>[];
  onValueChange: (value: T) => void;
  disabled?: boolean;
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
        className={cn(PALETTE_INPUT_CLASS, "cursor-pointer")}
      >
        <SelectValue>{selectedOption?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent
        sideOffset={4}
        collisionPadding={8}
        className="w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-1rem)] rounded-xl border-[var(--border-secondary)] bg-[var(--bg-l3-solid)] font-sans text-[var(--text-primary)] shadow-[var(--shadow-l2)]"
      >
        <SelectGroup>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              className="min-h-11 rounded-lg text-[15px] focus:bg-[var(--bg-cell-hover)] hover:bg-[var(--bg-cell-hover)] md:min-h-8 [&_svg]:text-accent [&>span:last-child]:truncate"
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
  secondary: "bg-muted text-foreground hover:bg-muted/70",
  ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
  destructive: "bg-destructive/10 text-destructive hover:bg-destructive/15",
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
        "inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium outline-none transition-[background-color,opacity,color] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 md:min-h-8 md:min-w-8",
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
    <div className="flex flex-wrap items-center justify-end gap-2 px-2 pt-2 pb-1">
      {children}
    </div>
  );
}

export function PaletteFieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="text-[13px] leading-[130%] text-destructive">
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
        <p role="alert" className="px-2 text-[13px] leading-[130%] text-destructive">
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
    <div className="flex flex-col items-center gap-1 px-2 py-6 text-center text-[13px] leading-[130%] text-muted-foreground">
      {children}
    </div>
  );
}
