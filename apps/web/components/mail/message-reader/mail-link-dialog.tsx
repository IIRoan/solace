import { useRef } from "react";
import { assessMailLink, describeMailLink } from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { ConfirmationDialogContent, Dialog } from "@workspace/ui/components/ui/dialog";
import { shownMailLinkUrl, type OpenedMailLink } from "@/lib/mail/mail-link-handoff";

export type MailLinkDialogState = { open: boolean; link: OpenedMailLink };

/** The link check for a plain click in a mail; `/mail/link` asks the same for a link opened in a tab of its own. */
export function MailLinkDialog({ state: { open, link }, onClose }: { state: MailLinkDialogState; onClose: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { title, lines } = describeMailLink(assessMailLink(link.url, link.text));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ConfirmationDialogContent
        title={title}
        description={lines.map((line) => (
          <span key={line} className="block text-foreground not-first:mt-2">
            {line}
          </span>
        ))}
        details={<p className="text-xs break-all text-muted-foreground">{shownMailLinkUrl(link.url)}</p>}
        // On Cancel, so an Enter held down on the link never opens it unread.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
      >
        <Button ref={cancelRef} size="sm" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="sm"
          onClick={() => {
            onClose();
            window.open(link.url, "_blank", "noopener,noreferrer");
          }}
        >
          Open link
        </Button>
      </ConfirmationDialogContent>
    </Dialog>
  );
}
