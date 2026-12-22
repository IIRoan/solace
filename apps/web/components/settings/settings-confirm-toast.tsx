"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import {
  MOTION_EASING,
  slideFadeIn,
  slideFadeOut,
} from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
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
