"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import {
  MOTION_EASING,
  slideFadeIn,
  slideFadeOut,
} from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
import { cn } from "@workspace/ui/lib/utils";
import { PaletteButton } from "@/components/command-palette/palette-ui";

const ENTER_MS = 240;
const EXIT_MS = 170;

/** Plays a deferred entrance after first paint, and runs an exit animation before calling `onDone`. */
function useDeferredToastMotion() {
  const cardRef = useRef<HTMLDivElement>(null);
  const exitingRef = useRef(false);

  useLayoutEffect(() => {
    const element = cardRef.current;
    if (!element) return;
    const animation = slideFadeIn(
      element,
      { y: 14, scale: 0.985 },
      { duration: ENTER_MS, easing: MOTION_EASING.reveal },
    );
    return () => animation?.cancel();
  }, []);

  const exitThen = (onDone: () => void) => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    const element = cardRef.current;
    if (!element) {
      onDone();
      return;
    }
    const animation = slideFadeOut(
      element,
      { y: 12, scale: 0.985 },
      { duration: EXIT_MS, easing: MOTION_EASING.exit },
    );
    if (!animation) {
      onDone();
      return;
    }
    animation.addEventListener("finish", () => onDone(), { once: true });
    animation.addEventListener("cancel", () => onDone(), { once: true });
  };

  return { cardRef, exitThen };
}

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
  const { cardRef, exitThen } = useDeferredToastMotion();

  const dismiss = () => {
    exitThen(() => {
      toast.dismiss(toastId);
      onCancel?.();
    });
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
        exitThen(() => {
          toast.dismiss(toastId);
          setPending(false);
        });
      });
  };

  return (
    <div
      ref={cardRef}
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

export type ConfirmInputToastOptions = {
  id: string;
  title: string;
  description: string;
  inputLabel: string;
  placeholder?: string;
  inputType?: "text" | "email" | "password";
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** Return an error message string if the value is invalid, or undefined when valid. */
  validate: (value: string) => string | undefined;
  /** True when the current value satisfies the prompt so the primary action visually activates. */
  isReady?: (value: string) => boolean;
  onConfirm: (value: string) => void | Promise<void>;
  onCancel?: () => void;
};

function CenteredInputToastCard({
  toastId,
  title,
  description,
  inputLabel,
  placeholder,
  inputType = "text",
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = true,
  validate,
  isReady,
  onConfirm,
  onCancel,
}: ConfirmInputToastOptions & { toastId: string | number }) {
  const titleId = useId();
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const { cardRef, exitThen } = useDeferredToastMotion();

  const ready = isReady ? isReady(value) : value.trim().length > 0;

  const dismiss = () => {
    exitThen(() => {
      toast.dismiss(toastId);
      onCancel?.();
    });
  };

  return (
    <div
      ref={cardRef}
      className="pointer-events-auto w-[min(520px,calc(100vw-2rem))] rounded-[18px] bg-popover px-4 pt-[15px] pb-[14px] text-popover-foreground shadow-[0_24px_54px_-12px_rgba(0,0,0,0.72),0_6px_18px_-4px_rgba(0,0,0,0.4)] ring-1 ring-inset ring-border dark:ring-foreground/[0.13]"
    >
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
          const validationError = validate(value);
          if (validationError) {
            setError(validationError);
            inputRef.current?.focus();
            return;
          }
          setPending(true);
          Promise.resolve()
            .then(() => onConfirm(value))
            .catch(() => {
              // Callers surface domain errors in their own toasts.
            })
            .finally(() => {
              exitThen(() => {
                toast.dismiss(toastId);
                setPending(false);
              });
            });
        }}
        className="flex flex-col gap-2.5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p
              id={titleId}
              className="text-[13.5px] leading-[1.35] font-semibold tracking-[-0.015em] text-foreground"
            >
              {title}
            </p>
            <p className="mt-1 text-[12.5px] leading-[1.4] text-muted-foreground">
              {description}
            </p>
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismiss}
            disabled={pending}
            className="-mt-0.5 -mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
          >
            <X className="size-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            ref={inputRef}
            id={fieldId}
            aria-label={inputLabel}
            type={inputType}
            value={value}
            placeholder={placeholder}
            autoFocus
            onChange={(event) => {
              setValue(event.target.value);
              setError(undefined);
            }}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            disabled={pending}
            className="h-10 min-w-0 flex-1 rounded-[10px] border-0 bg-background px-3 text-base text-foreground shadow-none ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:h-9 sm:text-[13.5px]"
          />
          <div className="flex shrink-0 items-center justify-end gap-2">
            <PaletteButton
              variant="secondary"
              disabled={pending}
              onClick={dismiss}
              className="h-10 rounded-[10px] px-3.5 sm:h-9 sm:min-h-9"
            >
              {cancelLabel}
            </PaletteButton>
            <PaletteButton
              type="submit"
              variant={destructive ? "destructive" : "primary"}
              loading={pending}
              className={cn(
                "h-10 rounded-[10px] px-3.5 sm:h-9 sm:min-h-9",
                destructive &&
                  ready &&
                  "bg-destructive text-destructive-foreground ring-destructive hover:bg-destructive/90 dark:bg-destructive dark:text-destructive-foreground dark:ring-destructive dark:hover:bg-destructive/90",
              )}
            >
              {pending || !destructive ? null : (
                <Trash2 className="size-3.5" />
              )}
              {confirmLabel}
            </PaletteButton>
          </div>
        </div>

        {error ? (
          <p id={errorId} role="alert" className="text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </div>
  );
}

/** Shows a centered floating command toast when a confirmation requires typed input. */
export function confirmInputToast(options: ConfirmInputToastOptions): void {
  toast.custom(
    (toastId) => <CenteredInputToastCard toastId={toastId} {...options} />,
    {
      id: options.id,
      duration: Infinity,
      position: "bottom-center",
      className:
        "!w-auto !max-w-none !border-0 !bg-transparent !p-0 !shadow-none",
    },
  );
}

export type ConfirmDeleteAccountToastOptions = {
  accountEmail: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
};

/** Shows the centered command toast for typed-email account deletion confirmation. */
export function confirmDeleteAccountToast({
  accountEmail,
  onConfirm,
  onCancel,
}: ConfirmDeleteAccountToastOptions): void {
  const expected = accountEmail?.trim().toLowerCase();
  confirmInputToast({
    id: "confirm-delete-account",
    title: "Delete your account?",
    description:
      "Deletes all mail, calendars, events, passkeys, and settings. Type your email to proceed.",
    inputLabel: "Type your email to confirm",
    placeholder: accountEmail ?? "you@solace.onl",
    inputType: "email",
    confirmLabel: "Delete",
    destructive: true,
    isReady: (typed) =>
      Boolean(expected) && typed.trim().toLowerCase() === expected,
    validate: (typed) =>
      expected && typed.trim().toLowerCase() === expected
        ? undefined
        : `That doesn’t match. Type ${accountEmail ?? "your account email"} to delete your account.`,
    onConfirm: () => onConfirm(),
    onCancel,
  });
}
