"use client";

import { useState } from "react";
import { AtSign, Copy, ExternalLink } from "lucide-react";
import { toast } from "@workspace/ui/lib/toast";
import {
  getSimpleLoginForward,
  getSimpleLoginForwardNotice,
  resolveMessageReplyFrom,
  SIMPLELOGIN_DONE_KEYWORD,
  type SimpleLoginAction,
  type SimpleLoginActionMode,
  type SimpleLoginForward,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/ui/dialog";
import { cn } from "@workspace/ui/lib/utils";
import type { MessageReaderController } from "../use-message-reader-controller";
import { MAIL_PAGE_BUTTON_CLASS, MailPageSection, MailPageTile } from "./mail-page";
import { DetailsSection } from "./message-reader-details-section";

async function copyAlias(alias: string) {
  try {
    await navigator.clipboard.writeText(alias);
    toast.success("Alias copied");
  } catch {
    toast.error("Unable to copy. Select the alias and copy it manually.");
  }
}

/** A mailto command only works from the mailbox SimpleLogin forwards to. */
function runnableAction({ action }: SimpleLoginForward, { message, props }: MessageReaderController) {
  if (action?.target.type !== "mailto") return action;
  return resolveMessageReplyFrom(props.identities ?? [], message) ? action : null;
}

/** The alias a SimpleLogin forward came through: at the top of its mail's page, or one of its `details`. */
export function MessageReaderSimpleLoginSection({
  controller,
  details = false,
}: {
  controller: MessageReaderController;
  details?: boolean;
}) {
  const { message, props } = controller;
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    mode: SimpleLoginActionMode;
  }>({ open: false, mode: "run" });
  const forward = getSimpleLoginForward(message);
  if (!forward) return null;
  const { alias, label, detail } = getSimpleLoginForwardNotice(forward, message.from);
  const title = alias ?? label;
  const onSimpleLoginAction = props.onSimpleLoginAction;
  const action = onSimpleLoginAction ? runnableAction(forward, controller) : null;
  const done = action !== null && message.keywords?.[SIMPLELOGIN_DONE_KEYWORD] === true;
  const undo = done ? action.undo : null;
  const openConfirm = (mode: SimpleLoginActionMode) => setConfirmState({ open: true, mode });

  const status = <p>{done ? `${action.doneLabel}.` : detail}</p>;
  const buttons = (
    <>
      {alias ? <CopyAliasButton alias={alias} /> : null}
      {undo ? (
        <Button variant="secondary" onClick={() => openConfirm("undo")} className={MAIL_PAGE_BUTTON_CLASS}>
          {undo.label}
          <ExternalLink aria-hidden className="size-4" />
        </Button>
      ) : action && !done ? (
        <Button variant="secondary" onClick={() => openConfirm("run")} className={MAIL_PAGE_BUTTON_CLASS}>
          {action.label}
        </Button>
      ) : null}
    </>
  );

  return (
    <>
      {details ? (
        <DetailsSection title="SimpleLogin alias">
          <div className="text-[14.5px] leading-normal text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            <p className="text-[15px] font-[550] text-foreground">{title}</p>
            {status}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5 empty:hidden">{buttons}</div>
        </DetailsSection>
      ) : (
        <MailPageSection
          label="SimpleLogin alias"
          leading={
            <MailPageTile>
              <AtSign className="size-5" />
            </MailPageTile>
          }
          title={title}
          details={status}
          action={buttons}
        />
      )}
      {action && onSimpleLoginAction ? (
        <SimpleLoginConfirmDialog
          action={action}
          state={confirmState}
          onClose={() => setConfirmState((current) => ({ ...current, open: false }))}
          onConfirm={(mode) => onSimpleLoginAction(message, mode)}
        />
      ) : null}
    </>
  );
}

function CopyAliasButton({ alias }: { alias: string }) {
  return (
    <Button
      variant="secondary"
      size="icon"
      aria-label={`Copy alias ${alias}`}
      onClick={() => {
        copyAlias(alias).catch(() => undefined);
      }}
      className={cn(MAIL_PAGE_BUTTON_CLASS, "w-10 px-0 pointer-coarse:w-11")}
    >
      <Copy aria-hidden className="size-4" />
    </Button>
  );
}

function SimpleLoginConfirmDialog({
  action,
  state,
  onClose,
  onConfirm,
}: {
  action: SimpleLoginAction;
  state: { open: boolean; mode: SimpleLoginActionMode };
  onClose: () => void;
  onConfirm: (mode: SimpleLoginActionMode) => void;
}) {
  const undo = action.undo;
  const confirm =
    state.mode === "undo" && undo
      ? {
          title: undo.confirmTitle,
          message: undo.confirmMessage,
          label: undo.confirmLabel,
          destructive: false,
        }
      : {
          title: action.confirmTitle,
          message: action.confirmMessage,
          label: action.label,
          destructive: action.kind !== "unsubscribe",
        };

  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showClose={false}
        className="max-w-md overflow-hidden border-border/50 bg-popover p-0 shadow-2xl"
      >
        <DialogHeader className="px-5 pt-5 pb-3">
          <DialogTitle>{confirm.title}</DialogTitle>
          <DialogDescription>{confirm.message}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 border-t border-border/50 px-5 py-4">
          <Button size="sm" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={confirm.destructive ? "destructive" : "default"}
            onClick={() => {
              onClose();
              onConfirm(state.mode);
            }}
          >
            {confirm.label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
