import { useRef } from "react";
import { Copy, Globe, ShieldAlert } from "lucide-react";
import { assessMailLink, describeMailLink } from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import {
  ConfirmationDialogContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { toast } from "@workspace/ui/lib/toast";
import { useMediaQuery } from "@/hooks/use-media-query";
import { shownMailLinkUrl, splitMailLinkUrl, type OpenedMailLink } from "@/lib/mail/mail-link-handoff";

export type MailLinkDialogState = { open: boolean; link: OpenedMailLink };

function copyLink(url: string) {
  navigator.clipboard.writeText(url).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link. Select the address and copy it."),
  );
}

/** The address as a browser shows it, with the site standing out from the rest, above what is wrong with it. */
function LinkAddress({ url, warnings }: { url: string; warnings: string[] }) {
  const { before, host, after } = splitMailLinkUrl(url);
  return (
    <div className="relative">
      <DialogDescription asChild className="text-foreground">
        <div>
          <p className="flex gap-2.5 rounded-xl bg-background py-3 pr-12 pl-3.5 text-[14.5px] leading-[1.375rem] text-muted-foreground">
            {warnings.length > 0 ? (
              <ShieldAlert aria-hidden className="mt-0.5 size-[18px] shrink-0 text-warning" />
            ) : (
              <Globe aria-hidden className="mt-0.5 size-[18px] shrink-0" />
            )}
            <span className="min-w-0 break-all">
              {before}
              <strong className="font-semibold text-foreground">{host}</strong>
              {after}
            </span>
          </p>
          {warnings.map((warning) => (
            <p key={warning} className="mt-3.5 text-pretty wrap-anywhere">
              {warning}
            </p>
          ))}
        </div>
      </DialogDescription>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Copy link"
        onClick={() => copyLink(url)}
        className="absolute top-[7px] right-[7px] text-muted-foreground"
      >
        <Copy aria-hidden />
      </Button>
    </div>
  );
}

/** The link check for a plain click in a mail; `/mail/link` asks the same for a link opened in a tab of its own. */
export function MailLinkDialog({ state: { open, link }, onClose }: { state: MailLinkDialogState; onClose: () => void }) {
  const wide = useMediaQuery("(min-width: 640px)");
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { title, lines } = describeMailLink(assessMailLink(link.url, link.text));
  // Never on Open link, so an Enter held down on the link does not open it unread.
  const takeFocus = (event: Event) => {
    event.preventDefault();
    (dialogRef.current ?? cancelRef.current)?.focus();
  };
  const openLink = () => {
    onClose();
    window.open(link.url, "_blank", "noopener,noreferrer");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {wide ? (
        <DialogContent
          ref={dialogRef}
          showClose={false}
          onOpenAutoFocus={takeFocus}
          className="w-[27.5rem] rounded-[22px] border-border/50 bg-popover"
        >
          <div className="p-6">
            <DialogTitle className="mb-4">{title}</DialogTitle>
            <LinkAddress url={link.url} warnings={lines.slice(1)} />
            <div className="mt-5 flex gap-2">
              <Button
                variant="secondary"
                onClick={onClose}
                className="h-10 flex-1 rounded-[10px] bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.12]"
              >
                Cancel
              </Button>
              <Button onClick={openLink} className="h-10 flex-1 rounded-[10px]">
                Open link
              </Button>
            </div>
          </div>
        </DialogContent>
      ) : (
        <ConfirmationDialogContent
          title={title}
          description={lines.map((line) => (
            <span key={line} className="block text-foreground not-first:mt-2">
              {line}
            </span>
          ))}
          details={<p className="text-xs break-all text-muted-foreground">{shownMailLinkUrl(link.url)}</p>}
          onOpenAutoFocus={takeFocus}
        >
          <Button ref={cancelRef} size="sm" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={openLink}>
            Open link
          </Button>
        </ConfirmationDialogContent>
      )}
    </Dialog>
  );
}
