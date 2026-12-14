import { useEffect, useRef, useState } from "react";
import {
  mailSignerReviewError,
  type createMailTrustReviewBridge,
  type MailTrustProblem,
  type MailTrustReviewAction,
} from "@workspace/calendar-core/mail-key-continuity";

type PendingReview = {
  id: number;
  problem: MailTrustProblem;
  resolve: (action: MailTrustReviewAction) => void;
};

export function useMailTrustReview(
  bridge: ReturnType<typeof createMailTrustReviewBridge>,
  accountId: string | null,
) {
  const [pending, setPending] = useState<PendingReview | null>(null);
  const sequence = useRef(0);
  const pendingRef = useRef<PendingReview | null>(null);
  useEffect(() => {
    setPending(null);
    const unsubscribe = bridge.subscribe((problem) => {
      pendingRef.current?.resolve("cancel");
      pendingRef.current = null;
      if (!problem || !accountId) {
        setPending(null);
        return Promise.resolve("cancel");
      }
      return new Promise<MailTrustReviewAction>((resolve) => {
        const next = { id: ++sequence.current, problem, resolve };
        pendingRef.current = next;
        setPending(next);
      });
    });
    return () => {
      unsubscribe();
      pendingRef.current?.resolve("cancel");
      pendingRef.current = null;
    };
  }, [accountId, bridge]);
  const settle = (action: MailTrustReviewAction) => {
    const current = pendingRef.current;
    if (!current || current.id !== pending?.id) return;
    current.resolve(action);
    pendingRef.current = null;
    setPending(null);
  };
  return {
    problem: pending?.problem ?? null,
    reviewId: pending?.id ?? 0,
    settle,
  };
}

export function useMailSignerReview(
  review: () => Promise<boolean>,
  notify: (message: string, tone: "success" | "error") => void,
  recheck?: () => Promise<unknown>,
) {
  const [busy, setBusy] = useState(false);
  async function open() {
    setBusy(true);
    try {
      if (!(await review())) return;
      notify("Public key saved", "success");
      if (recheck) await recheck().catch(() => notify("Reopen the message to check its signature.", "error"));
    } catch (error) {
      notify(mailSignerReviewError(error), "error");
    } finally {
      setBusy(false);
    }
  }
  return { busy, open };
}
