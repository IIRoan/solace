import type { SessionDataScope } from "@workspace/native-core/lib/session-data-lifecycle";

export type ToastVariant = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onPress: () => void;
}

export interface ToastOptions {
  /** Milliseconds on screen; null keeps it until dismissed, for work that would otherwise be lost. */
  duration?: number | null;
  action?: ToastAction;
  /** Runs when the toast is closed by hand without its action, never when it times out or its session ends. */
  onDismiss?: () => void;
}

export interface ToastMessage {
  id: number;
  message: string;
  variant: ToastVariant;
  duration: number | null;
  action?: ToastAction;
  onDismiss?: () => void;
  scope: SessionDataScope | null;
}

const BRIEF_MS = 3200;
/** Long enough to read an error or reach its button, as on web. */
const LINGER_MS = 8000;
const MAX_TOASTS = 3;

export function toastDuration(variant: ToastVariant, options?: ToastOptions): number | null {
  if (options?.duration !== undefined) return options.duration;
  return variant === "error" || options?.action ? LINGER_MS : BRIEF_MS;
}

/** The oldest timed toasts make room; one that holds unsaved work never does. */
export function enqueueToast(toasts: readonly ToastMessage[], next: ToastMessage): ToastMessage[] {
  let excess = toasts.length + 1 - MAX_TOASTS;
  const kept = toasts.filter((toast) => {
    if (toast.duration === null || excess <= 0) return true;
    excess -= 1;
    return false;
  });
  return [...kept, next];
}

/** A toast can name an event or a folder and its action acts on that account, so none outlives its session. */
export function toastsForScope(
  toasts: ToastMessage[],
  scope: SessionDataScope | null,
): ToastMessage[] {
  const kept = toasts.filter((toast) => toast.scope === scope);
  return kept.length === toasts.length ? toasts : kept;
}

/** What a screen reader says when the toast appears, since its focus stays where it was. */
export function toastAnnouncement({ message, action }: Pick<ToastMessage, "message" | "action">): string {
  return action
    ? `${message.replace(/\.$/, "")}. ${action.label} is available at the bottom of the screen.`
    : message;
}
