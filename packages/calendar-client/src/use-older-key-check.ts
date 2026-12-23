import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { olderKeyUseText, type OlderKeyUse } from "./older-key-use";

export const OLDER_KEYS_LABEL = "Older encryption keys";
const EXPLANATION =
  "Your earlier keys are kept so older mail and events still open. Check on this device what needs them.";

/** Runs the check for the settings row of both mail clients; leaving the page stops it. */
export function useOlderKeyCheck(
  run: (options: {
    signal: AbortSignal;
    onProgress: (messagesRead: number) => void;
  }) => Promise<OlderKeyUse>,
  onError: (error: unknown) => void,
) {
  const controller = useRef<AbortController | null>(null);
  const [messagesRead, setMessagesRead] = useState(0);
  useEffect(() => () => controller.current?.abort(), []);
  const { data, isPending, mutate } = useMutation({
    mutationFn: () => {
      const { signal } = (controller.current = new AbortController());
      setMessagesRead(0);
      return run({ signal, onProgress: setMessagesRead });
    },
    onError: (error) => {
      if (!controller.current?.signal.aborted) onError(error);
    },
  });
  return {
    detail: isPending
      ? `Checking… ${messagesRead} ${messagesRead === 1 ? "message" : "messages"} so far.`
      : data
        ? olderKeyUseText(data)
        : EXPLANATION,
    isChecking: isPending,
    start: () => mutate(),
  };
}
