"use client";

import * as React from "react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";

import { cn } from "@workspace/ui/lib/utils";

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        // Phones give every button a 44px minimum, which belongs to the hit area here and not to the box.
        "min-h-0 min-w-0 max-md:after:-inset-3.5",
        "peer relative border-input-border data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground data-[state=checked]:border-accent focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive size-4 shrink-0 rounded-[4px] border shadow-xs transition-[color,background-color,border-color,box-shadow] duration-200 ease-out outline-none focus-visible:ring-[3px] hover:border-ring/70 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50 after:absolute after:-inset-1.5",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current"
      >
        {props.checked === "indeterminate" ? (
          <svg
            width="9"
            height="9"
            viewBox="0 0 9 9"
            fill="currentcolor"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              d="M0.75 4.5C0.75 4.09 1.09 3.75 1.5 3.75H7.5C7.91 3.75 8.25 4.09 8.25 4.5C8.25 4.91 7.91 5.25 7.5 5.25H1.5C1.09 5.25 0.75 4.91 0.75 4.5Z"
            />
          </svg>
        ) : (
          <svg
            width="9"
            height="9"
            viewBox="0 0 9 9"
            fill="currentcolor"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              d="M8.54 0.62C8.88 0.85 8.98 1.31 8.75 1.66L4.51 8.16C4.39 8.34 4.19 8.47 3.98 8.49C3.76 8.52 3.54 8.45 3.38 8.31L0.62 5.81C0.31 5.53 0.29 5.06 0.56 4.75C0.84 4.44 1.32 4.42 1.62 4.7L3.73 6.6L7.5 0.84C7.72 0.49 8.19 0.4 8.54 0.62Z"
            />
          </svg>
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
