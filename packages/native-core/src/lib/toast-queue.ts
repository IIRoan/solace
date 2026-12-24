import { toastLingerMs } from "@workspace/calendar-core/toast-linger";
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
const MAX_TOASTS = 3;
/** Leaves most of the screen free, and room for one passing toast, however much unsaved work is waiting. */
const MAX_LASTING_TOASTS = 2;

/** Long enough to read an error or reach its button, as on web. */
export function toastDuration(message: string, variant: ToastVariant, options?: ToastOptions): number | null {
  if (options?.duration !== undefined) return options.duration;
  return variant === "error" || options?.action ? toastLingerMs(message) : BRIEF_MS;
}

/** The oldest timed toasts make room; one that holds unsaved work never does. */
export function enqueueToast(toasts: readonly ToastMessage[], next: ToastMessage): ToastMessage[] {
  let excess = shownToasts(toasts).shown.length + 1 - MAX_TOASTS;
  const kept = toasts.filter((toast) => {
    if (toast.duration === null || excess <= 0) return true;
    excess -= 1;
    return false;
  });
  return [...kept, next];
}

/** The newest toasts that stay until dismissed; the older ones wait and come up as those are dealt with. */
export function shownToasts(toasts: readonly ToastMessage[]): { shown: ToastMessage[]; waiting: number } {
  const lasting = toasts.filter((toast) => toast.duration === null);
  const waiting = new Set(lasting.slice(0, -MAX_LASTING_TOASTS));
  return { shown: toasts.filter((toast) => !waiting.has(toast)), waiting: waiting.size };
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
