"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  MAIL_KEY_CONTINUITY_ENABLED,
  mailTrustReviewContent,
  mailTrustReviewFingerprint,
  type MailTrustProblem,
  type MailTrustReviewAction,
} from "@workspace/calendar-core";
import { useMailTrustReview } from "@workspace/calendar-client/use-mail-trust-review";
import { Button } from "@workspace/ui/components/ui/button";
import { Checkbox } from "@workspace/ui/components/ui/checkbox";
import {
  ConfirmationDialogContent,
  Dialog,
} from "@workspace/ui/components/ui/dialog";
import {
  configureMailTrustQueryClient,
  mailTrustReviewBridge,
} from "@/lib/mail/mail-trust";

export function MailTrustReview({ accountId }: { accountId: string | null }) {
  if (!MAIL_KEY_CONTINUITY_ENABLED) return null;
  return <ActiveMailTrustReview accountId={accountId} />;
}
function ActiveMailTrustReview({ accountId }: { accountId: string | null }) {
  const queries = useQueryClient();
  const review = useMailTrustReview(mailTrustReviewBridge, accountId);
  useEffect(() => configureMailTrustQueryClient(queries), [queries]);
  if (!review.problem) return null;
  return (
    <MailTrustReviewDialog
      key={review.reviewId}
      problem={review.problem}
      settle={review.settle}
    />
  );
}
type ReviewProps = {
  problem: MailTrustProblem;
  settle: (action: MailTrustReviewAction) => void;
};
export function MailTrustReviewDialog({ problem, settle }: ReviewProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const review = mailTrustReviewContent(problem, confirmReset);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) settle("cancel");
      }}
    >
      <ConfirmationDialogContent
        title={review.title}
        description={review.description}
        details={
          confirmReset ? (
            <label className="flex min-h-11 cursor-pointer items-start gap-2">
              <Checkbox
                checked={resetAcknowledged}
                onCheckedChange={(value) =>
                  setResetAcknowledged(value === true)
                }
                aria-label="I understand all saved correspondent keys will be forgotten"
              />
              I understand all saved correspondent keys will be forgotten.
            </label>
          ) : (
            <>
              {review.facts.length > 0 ? (
                <dl className="space-y-3 [&_dt]:mb-1 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
                  {review.facts.map(({ label, value, fingerprint }) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd dir="ltr">
                        {fingerprint ? (
                          <Fingerprint value={value} />
                        ) : (
                          <span className="font-medium select-text">{value}</span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <p className="text-pretty text-muted-foreground">{review.notice}</p>
              <MailTrustPinRemoval problem={problem} settle={settle} />
            </>
          )
        }
      >
        <Button variant="outline" onClick={() => settle("cancel")}>
          Cancel
        </Button>
        {confirmReset ? (
          <Button
            variant="destructive"
            disabled={!resetAcknowledged}
            onClick={() => settle("reset")}
          >
            Reset saved key history
          </Button>
        ) : (
          <>
            {review.reset ? (
              <Button variant="outline" onClick={() => setConfirmReset(true)}>
                Reset key history…
              </Button>
            ) : null}
            {review.retry ? (
              <Button variant="outline" onClick={() => settle("retry")}>
                Retry
              </Button>
            ) : null}
            {review.approve ? (
              <Button onClick={() => settle("approve")}>{review.approve}</Button>
            ) : null}
          </>
        )}
      </ConfirmationDialogContent>
    </Dialog>
  );
}
function Fingerprint({ value }: { value: string }) {
  return (
    <code
      dir="ltr"
      className="block max-w-[39ch] font-mono text-sm leading-6 text-balance select-text"
    >
      {mailTrustReviewFingerprint(value)}
    </code>
  );
}

// A selection far down the list must not leave the confirmation scrolled past the address.
function focusRemovalPrompt(prompt: HTMLParagraphElement | null) {
  prompt?.focus();
}

function MailTrustPinRemoval({ problem, settle }: ReviewProps) {
  const [selected, setSelected] = useState<{
    email: string;
    fingerprint: string;
  } | null>(null);
  if (problem.kind !== "capacity" || !problem.removablePins?.length)
    return null;
  if (selected)
    return (
      <div className="flex flex-col gap-2 [&>button]:h-auto [&>button]:min-h-11 [&>button]:whitespace-normal">
        <p ref={focusRemovalPrompt} tabIndex={-1}>
          This forgets only the saved key for {selected.email}. Compare that
          person&apos;s fingerprint through another trusted channel before
          sending to them again.
        </p>
        <Fingerprint value={selected.fingerprint} />
        <Button
          variant="destructive"
          onClick={() => settle({ kind: "remove", ...selected })}
        >
          Remove selected saved key
        </Button>
        <Button variant="outline" onClick={() => setSelected(null)}>
          Choose another saved key
        </Button>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        Remove one saved key to make room. Every other saved key will be kept.
      </p>
      <div
        className="flex flex-col gap-1"
        aria-label="Saved keys available to remove"
      >
        {problem.removablePins.map((pin) => (
          <Button
            key={pin.email}
            variant="outline"
            className="h-auto min-h-11 justify-start text-left whitespace-normal wrap-anywhere"
            onClick={() => setSelected(pin)}
          >
            Select {pin.email}
          </Button>
        ))}
      </div>
    </div>
  );
}
