"use client";

import { ShieldCheck, ShieldX, Shield } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import { DropdownPanel } from "@workspace/ui/solace";
import {
  getMailAuthNotice,
  type MailAuthResultsFields,
  type MailSignatureNoticeInput,
  type MailSimpleLoginFields,
} from "@workspace/calendar-core";

export function AuthResultsBadge({
  message,
  security,
  showLabel = false,
}: {
  message: MailAuthResultsFields & MailSimpleLoginFields;
  security?: MailSignatureNoticeInput;
  showLabel?: boolean;
}) {
  const notice = getMailAuthNotice(message, security);
  if (!notice) return null;
  const { tone, label, summary } = notice;
  const Icon = tone === "pass" ? ShieldCheck : tone === "fail" ? ShieldX : Shield;
  const color =
    tone === "pass"
      ? "text-success"
      : tone === "fail"
        ? "text-destructive"
        : "text-muted-foreground";

  return (
    <DropdownPanel
      align="start"
      width={272}
      trigger={
        <button
          type="button"
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center rounded-sm",
            color,
            showLabel
              ? "min-h-6 gap-2 text-sm font-medium hover:underline pointer-coarse:min-h-11"
              : "relative after:absolute after:-inset-[5px]",
          )}
          aria-label={label}
        >
          <Icon className={showLabel ? "size-4" : "size-3.5"} strokeWidth={2.25} aria-hidden />
          {showLabel && label}
        </button>
      }
    >
      <div className="flex flex-col gap-1 p-3">
        <p className="text-sm font-medium leading-tight text-[var(--text-primary)]">
          Mail server checks
        </p>
        {summary.map((line) => (
          <p key={line} className="text-xs leading-snug text-[var(--text-secondary)]">
            {line}
          </p>
        ))}
        <p className="mt-1 text-xs leading-snug text-muted-foreground">
          These checks apply to the sending domain. Solace checks PGP signatures separately.
        </p>
      </div>
    </DropdownPanel>
  );
}
