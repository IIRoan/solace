import Link from "next/link";
import { useState } from "react";
import { reviewCurrentMailSenderKey } from "@/lib/mail/mail-trust-lifecycle";
import { Info, KeyRound, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  getMailSecurityNotice,
  getMailSignatureNotice,
  MAIL_READABLE_METADATA,
  MAIL_KEY_CONTINUITY_ENABLED,
  type MailSenderKeyTrustState,
  type MailSecurityNoticeInput,
} from "@workspace/calendar-core";
import { DropdownPanel } from "@workspace/ui/solace";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";

export function MailSecurityBadge(props: MailSecurityNoticeInput & { senderEmail?: string }) {
  const meta = getMailSecurityNotice(props);
  const signer = getMailSignatureNotice(props);
  const warning = meta.tone === "warning";
  const readingLimit = props.readState === "read_limit";
  if (!signer && !warning && !readingLimit) return null;

  const captioned = warning ? null : signer;
  let Icon = Shield;
  if (warning) Icon = ShieldAlert;
  else if (readingLimit) Icon = Info;
  else if (signer?.confirmed) Icon = ShieldCheck;
  else if (props.signatureVerificationState === "not_signed") Icon = KeyRound;

  return (
    <DropdownPanel
      width={296}
      align="start"
      trigger={
        <button
          type="button"
          title={signer?.label ?? meta.label}
          className={cn(
            "-mx-1.5 inline-flex min-h-6 cursor-pointer items-center gap-2 self-start rounded-md px-1.5 text-left text-sm text-muted-foreground transition-colors hover:text-foreground pointer-coarse:min-h-11",
            signer?.confirmed && "font-medium text-success hover:text-success",
            warning && "text-destructive hover:text-destructive",
          )}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          {captioned?.caption ?? meta.label}
        </button>
      }
    >
      <div className="flex flex-col gap-2 p-3">
        <p className="text-sm font-medium leading-tight text-[var(--text-primary)]">
          {meta.label}
        </p>
        {captioned?.caption && captioned.description !== meta.description && (
          <p className="text-xs leading-snug text-[var(--text-secondary)]">{captioned.description}</p>
        )}
        <p className="text-xs leading-snug text-[var(--text-secondary)]">
          {meta.description}
        </p>
        <p className="text-xs leading-snug text-[var(--text-secondary)]">
          {MAIL_READABLE_METADATA}
        </p>
        <SenderKeyReviewAction
          email={props.senderEmail}
          state={props.senderKeyTrustState}
        />
        <Link
          href="/privacy#mail-encryption"
          target="_blank"
          rel="noopener noreferrer"
          className="cursor-pointer text-xs text-[var(--text-link)] underline-offset-2 hover:underline"
        >
          Encryption details
        </Link>
      </div>
    </DropdownPanel>
  );
}

function SenderKeyReviewAction({
  email,
  state,
}: {
  email?: string;
  state?: MailSenderKeyTrustState;
}) {
  const [busy, setBusy] = useState(false);
  if (!MAIL_KEY_CONTINUITY_ENABLED || !email || state?.kind !== "key_changed")
    return null;
  const review = () => {
    setBusy(true);
    void reviewCurrentMailSenderKey(email)
      .then(() => {
        setBusy(false);
        toast.info("Reopen this message to check its sender key again.");
      })
      .catch(() => {
        setBusy(false);
        toast.error(
          "The sender key could not be reviewed. Saved keys were kept.",
        );
      });
  };
  return (
    <Button variant="outline" disabled={busy} onClick={review}>
      Review sender key
    </Button>
  );
}
