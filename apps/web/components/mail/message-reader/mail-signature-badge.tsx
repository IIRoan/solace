import { useMailSignerReview } from "@workspace/calendar-client/use-mail-trust-review";
import {
  mailSignerPrompt,
  resolveMailMessageContext,
  type PgpSignatureVerificationState,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { toast } from "@workspace/ui/lib/toast";
import type { MessageReaderController, MessageReaderViewModel } from "@/components/mail/use-message-reader-controller";
import { MailSecurityBadge } from "./mail-security-badge";

export function MailSignatureBadge({ controller, view }: {
  controller: MessageReaderController;
  view: MessageReaderViewModel;
}) {
  const { props } = controller;
  return (
    <MailSecurityBadge
      messageState={view.messageState}
      accountEncryptedAtRest={props.accountEncryptedAtRest}
      signatureVerificationState={props.signatureVerificationState}
      senderKeyTrustState={props.senderKeyTrustState}
      senderEmail={view.senderEmail}
      readState={props.readState ?? "pending"}
      messageContext={resolveMailMessageContext(view.message, props.mailboxes)}
      message={view.message}
    />
  );
}

export function MailSignerPrompt({
  review,
  signature,
}: {
  review: () => Promise<boolean>;
  signature: PgpSignatureVerificationState;
}) {
  const { busy, open } = useMailSignerReview(review, (message, tone) => toast[tone](message));
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-xl bg-hover px-4 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-60">{mailSignerPrompt(signature)}</p>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 cursor-pointer text-accent"
        disabled={busy}
        onClick={open}
      >
        Review key
      </Button>
    </div>
  );
}
