"use client";

import { useId, useRef, useState } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import { toast } from "@workspace/ui/lib/toast";
import { PALETTE_INPUT_CLASS } from "../command-palette/palette-styles";
import { PaletteButton } from "../command-palette/palette-ui";

export type ConfirmActionToastOptions = {
  /** Stable toast id so repeated clicks update instead of stacking duplicate prompts. */
  id: string;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
};

function ConfirmActionToastCard({
  toastId,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = true,
  onConfirm,
  onCancel,
}: ConfirmActionToastOptions & { toastId: string | number }) {
  const titleId = useId();
  const descriptionId = useId();
  const [pending, setPending] = useState(false);

  const dismiss = () => {
    toast.dismiss(toastId);
    onCancel?.();
  };

  const confirm = () => {
    if (pending) return;
    setPending(true);
    Promise.resolve()
      .then(() => onConfirm())
      .catch(() => {
        // Callers surface domain errors in their own toasts.
      })
      .finally(() => {
        toast.dismiss(toastId);
        setPending(false);
      });
  };

  return (
    <div
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss();
        }
      }}
      className="flex w-full min-w-0 flex-col"
    >
      <div className="flex items-start gap-2.5">
        {destructive ? (
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-destructive/15 text-destructive ring-1 ring-inset ring-destructive/25"
          >
            <AlertTriangle className="size-3.5" />
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <p
            id={titleId}
            className="text-[13.5px] leading-[1.35] font-semibold text-foreground break-words"
          >
            {title}
          </p>
          {description ? (
            <p
              id={descriptionId}
              className="mt-1 text-[12.5px] leading-[1.4] text-muted-foreground"
            >
              {description}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          disabled={pending}
          className="-mt-1 -mr-1.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <PaletteButton
          variant="ghost"
          autoFocus
          disabled={pending}
          onClick={dismiss}
        >
          {cancelLabel}
        </PaletteButton>
        <PaletteButton
          variant={destructive ? "destructive" : "primary"}
          loading={pending}
          onClick={confirm}
        >
          {confirmLabel}
        </PaletteButton>
      </div>
    </div>
  );
}

/** Shows a confirmation prompt in the global toaster instead of shifting settings layout inline. */
export function confirmActionToast(options: ConfirmActionToastOptions): void {
  toast.custom(
    (toastId) => <ConfirmActionToastCard toastId={toastId} {...options} />,
    {
      id: options.id,
      duration: Infinity,
    },
  );
}

export type ConfirmDeleteAccountToastOptions = {
  accountEmail: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
};

function DeleteAccountToastCard({
  toastId,
  accountEmail,
  onConfirm,
  onCancel,
}: ConfirmDeleteAccountToastOptions & { toastId: string | number }) {
  const titleId = useId();
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [typedEmail, setTypedEmail] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  const dismiss = () => {
    toast.dismiss(toastId);
    onCancel?.();
  };

  return (
    <form
      noValidate
      role="alertdialog"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          dismiss();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        const expected = accountEmail?.trim().toLowerCase();
        if (!expected || typedEmail.trim().toLowerCase() !== expected) {
          setError(
            `That doesn’t match. Type ${accountEmail ?? "your account email"} to delete your account.`,
          );
          inputRef.current?.focus();
          return;
        }
        setPending(true);
        Promise.resolve()
          .then(() => onConfirm())
          .catch(() => {
            // Callers surface domain errors in their own toasts.
          })
          .finally(() => {
            toast.dismiss(toastId);
            setPending(false);
          });
      }}
      className="flex w-full min-w-0 flex-col"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-destructive/15 text-destructive ring-1 ring-inset ring-destructive/25"
        >
          <AlertTriangle className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p
            id={titleId}
            className="text-[13.5px] leading-[1.35] font-semibold text-foreground"
          >
            Delete your account?
          </p>
          <p className="mt-1 text-[12.5px] leading-[1.4] text-muted-foreground">
            This permanently deletes your account, mailbox and all its mail,
            calendars, events, categories, subscriptions, passkeys, and
            settings. This cannot be undone.
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={dismiss}
          disabled={pending}
          className="-mt-1 -mr-1.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-1.5">
        <label
          htmlFor={fieldId}
          className="text-[12.5px] font-medium text-muted-foreground"
        >
          Type your email to confirm
        </label>
        <input
          ref={inputRef}
          id={fieldId}
          aria-label="Type your email to confirm"
          type="email"
          value={typedEmail}
          placeholder={accountEmail ?? "you@solace.onl"}
          onChange={(event) => {
            setTypedEmail(event.target.value);
            setError(undefined);
          }}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={pending}
          className={PALETTE_INPUT_CLASS}
        />
        {error ? (
          <p id={errorId} role="alert" className="text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex items-center justify-end gap-2">
        <PaletteButton
          variant="ghost"
          autoFocus
          disabled={pending}
          onClick={dismiss}
        >
          Cancel
        </PaletteButton>
        <PaletteButton type="submit" variant="destructive" loading={pending}>
          {pending ? null : <Trash2 className="size-3.5" />}
          Delete my account
        </PaletteButton>
      </div>
    </form>
  );
}

/** Shows the typed-email account deletion confirmation inside the global toaster. */
export function confirmDeleteAccountToast(
  options: ConfirmDeleteAccountToastOptions,
): void {
  toast.custom(
    (toastId) => <DeleteAccountToastCard toastId={toastId} {...options} />,
    {
      id: "confirm-delete-account",
      duration: Infinity,
    },
  );
}
