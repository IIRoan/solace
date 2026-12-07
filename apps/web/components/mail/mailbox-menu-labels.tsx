"use client";

import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import type { LabelDef } from "@/lib/mail/types";
import { resolveLabelDisplayColor } from "@workspace/calendar-core";
import {
  SimpleTooltip,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/ui/tooltip";

export const MAILBOX_MENU_ROW_CLASS =
  "flex h-9 w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 text-left text-[15px] text-foreground transition-colors hover:bg-[var(--bg-cell-hover)] focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-11";

export function MailboxMenuHeading({
  action,
  children,
}: {
  action: { label: string; icon: ReactNode; disabled: boolean; onClick: () => void };
  children: ReactNode;
}) {
  return (
    <div className="flex h-8 items-center justify-between pr-1 pl-2.5">
      <h2 className="text-[13.5px] font-medium text-muted-foreground">{children}</h2>
      <SimpleTooltip content={action.label}>
        <button
          type="button"
          onClick={action.onClick}
          disabled={action.disabled}
          aria-label={action.label}
          className="flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[var(--bg-cell-hover)] hover:text-foreground disabled:opacity-40 pointer-coarse:size-11"
        >
          {action.icon}
        </button>
      </SimpleTooltip>
    </div>
  );
}

/** Full name on hover or keyboard focus, only when the `data-sidebar-name` child is cut short. */
export function TruncatedNameTooltip({
  name,
  children,
}: {
  name: string;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        const label = triggerRef.current?.querySelector("[data-sidebar-name]");
        setOpen(next && !!label && label.scrollWidth > label.clientWidth);
      }}
    >
      <TooltipTrigger ref={triggerRef} asChild>
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">{name}</TooltipContent>
    </Tooltip>
  );
}

export function MailboxMenuLabels({
  labels,
  activeLabelId,
  isBusy,
  onSelectLabel,
  onOpenLabels,
}: {
  labels: LabelDef[];
  activeLabelId: string | null;
  isBusy: boolean;
  onSelectLabel: (labelId: string) => void;
  onOpenLabels: () => void;
}) {
  return (
    <div className="mt-2">
      <MailboxMenuHeading
        action={{
          label: "Manage labels",
          icon: <Plus aria-hidden size={16} strokeWidth={2} />,
          disabled: isBusy,
          onClick: onOpenLabels,
        }}
      >
        Labels
      </MailboxMenuHeading>
      {labels.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {labels.map((label) => {
            const isSelected = activeLabelId === label.id;
            return (
              <li key={label.id}>
                <TruncatedNameTooltip name={label.name}>
                  <button
                    type="button"
                    aria-current={isSelected ? "page" : undefined}
                    onClick={() => onSelectLabel(label.id)}
                    className={cn(MAILBOX_MENU_ROW_CLASS, isSelected && "bg-muted font-medium")}
                  >
                    <span aria-hidden className="flex size-[17px] shrink-0 items-center justify-center">
                      <span
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: resolveLabelDisplayColor(label.color) }}
                      />
                    </span>
                    <span data-sidebar-name className="truncate">
                      {label.name}
                    </span>
                  </button>
                </TruncatedNameTooltip>
              </li>
            );
          })}
        </ul>
      ) : (
        <button type="button" onClick={onOpenLabels} disabled={isBusy} className={MAILBOX_MENU_ROW_CLASS}>
          <Plus aria-hidden className="size-[17px] shrink-0 text-muted-foreground" />
          <span>New label</span>
        </button>
      )}
    </div>
  );
}
