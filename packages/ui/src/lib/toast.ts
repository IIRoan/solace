import { toast as sonnerToast, type ExternalToast } from "sonner";

type ShowToast = typeof sonnerToast.message;

/** Long enough to read an error or reach an action; sonner pauses the timer while the pointer is on the toasts. */
const LINGER = { duration: 8000, closeButton: true } satisfies ExternalToast;

const withDuration =
  (show: ShowToast, error: boolean): ShowToast =>
  (...args) => {
    const [message, data] = args;
    return error || data?.action ? show(message, { ...LINGER, ...data }) : show(...args);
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
