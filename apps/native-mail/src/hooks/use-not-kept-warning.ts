import { useToast } from "@workspace/native-core/providers/ToastProvider";

const NOT_KEPT = "Keep Solace open until your message is sent. This device couldn't store a copy of it.";
const warnedScopes = new Set<string>();

/** Said once per message, because on a full disk every later change fails the same way. */
export function useNotKeptWarning(): (sendScope: string) => void {
  const { toast } = useToast();
  return (sendScope) => {
    if (warnedScopes.has(sendScope)) return;
    warnedScopes.add(sendScope);
    toast(NOT_KEPT, "error");
  };
}
