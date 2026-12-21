"use client";

import { useId } from "react";
import { useTheme } from "next-themes";
import { cn } from "@workspace/ui/lib/utils";

const themes = ["Light", "Dark", "System"] as const;

function CalendarPreview({ dark, split }: { dark: boolean; split?: boolean }) {
  return (
    <span
      className={cn(
        "absolute inset-0 flex gap-2 p-2",
        dark
          ? "bg-foreground text-background dark:bg-background dark:text-foreground"
          : "bg-background text-foreground dark:bg-foreground dark:text-background",
        split && "[clip-path:inset(0_0_0_50%)]",
      )}
    >
      <span className="flex w-1/5 flex-col gap-1 pt-1">
        <span className="mb-1 size-2 rounded-full bg-current" />
        <span className="h-1 rounded-full bg-current opacity-30" />
        <span className="h-1 w-2/3 rounded-full bg-current opacity-30" />
      </span>
      <span className="grid flex-1 grid-cols-3 grid-rows-4 gap-1 rounded-md bg-current/10 p-1.5">
        <span className="row-span-2 rounded-sm bg-current opacity-50" />
        <span className="col-start-2 row-span-2 row-start-2 rounded-sm bg-current opacity-80" />
        <span className="col-start-3 row-start-4 rounded-sm bg-current opacity-40" />
      </span>
    </span>
  );
}

export function ThemePicker() {
  const name = useId();
  const { theme, setTheme } = useTheme();
  const selected = theme === "light" || theme === "dark" ? theme : "system";
  return (
    <fieldset className="min-w-0">
      <legend className="mb-3 text-sm font-medium">Theme on this device</legend>
      <div className="grid max-w-md grid-cols-3 gap-3">
        {themes.map((label) => {
          const value = label.toLowerCase();
          return (
            <label key={label} className="flex cursor-pointer flex-col items-center gap-2">
              <input
                type="radio"
                className="peer sr-only"
                name={name}
                value={value}
                checked={selected === value}
                onChange={() => setTheme(value)}
              />
              <span
                aria-hidden
                className="relative h-16 w-full overflow-hidden rounded-xl ring-1 ring-border peer-checked:ring-2 peer-checked:ring-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring sm:h-20"
              >
                <CalendarPreview dark={value === "dark"} />
                {value === "system" ? <CalendarPreview dark split /> : null}
              </span>
              <span className="text-sm text-muted-foreground peer-checked:font-semibold peer-checked:text-foreground">
                {label}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
