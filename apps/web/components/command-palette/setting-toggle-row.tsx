import type { ComponentType } from "react";

import { cn } from "@workspace/ui/lib/utils";

import { PaletteIconBox } from "./palette-ui";
import { PALETTE_ROW_CLASS } from "./palette-styles";

type SettingToggleRowProps = {
  checked: boolean;
  description?: string;
  icon?: ComponentType<{ className?: string }>;
  label: string;
  onToggle: () => void;
  disabled?: boolean;
};

export function ToggleIndicator({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ease-out",
        checked
          ? "bg-accent"
          : "bg-foreground/18 ring-1 ring-inset ring-border dark:bg-muted",
      )}
    >
      <span
        className={cn(
          "block size-4 rounded-full bg-background shadow-sm transition-transform duration-200 ease-out dark:bg-foreground/85",
          checked && "translate-x-4 dark:bg-accent-foreground",
        )}
      />
    </span>
  );
}

export function SettingToggleRow({
  checked,
  description,
  icon: Icon,
  label,
  onToggle,
  disabled = false,
}: SettingToggleRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={PALETTE_ROW_CLASS}
    >
      {Icon ? (
        <PaletteIconBox>
          <Icon className="size-4" />
        </PaletteIconBox>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-[1.35] font-medium text-foreground">
          {label}
        </div>
        {description ? (
          <div className="mt-0.5 text-[13px] leading-[1.35] text-muted-foreground">
            {description}
          </div>
        ) : null}
      </div>
      <ToggleIndicator checked={checked} />
    </button>
  );
}
