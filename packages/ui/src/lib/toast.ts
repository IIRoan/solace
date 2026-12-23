import { toast as sonnerToast } from "sonner";
import { toastLingerMs } from "@workspace/calendar-core/toast-linger";

type ShowToast = typeof sonnerToast.message;

/** Errors and toasts with an action linger; sonner pauses the timer while the pointer is on the toasts. */
const withDuration =
  (show: ShowToast, error: boolean): ShowToast =>
  (...args) => {
    const [message, data] = args;
    if (!error && !data?.action) return show(...args);
    return show(message, { duration: toastLingerMs(message, data?.description), closeButton: true, ...data });
  };

export const toast: typeof sonnerToast = Object.assign(withDuration(sonnerToast, false), {
  ...sonnerToast,
  success: withDuration(sonnerToast.success, false),
  info: withDuration(sonnerToast.info, false),
  warning: withDuration(sonnerToast.warning, false),
  error: withDuration(sonnerToast.error, true),
  message: withDuration(sonnerToast.message, false),
  loading: withDuration(sonnerToast.loading, false),
});
