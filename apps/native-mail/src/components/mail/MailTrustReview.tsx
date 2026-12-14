import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import {
  MAIL_KEY_CONTINUITY_ENABLED,
  mailTrustReviewContent,
  mailTrustReviewFingerprint,
  type MailTrustProblem,
  type MailTrustReviewAction,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useMailTrustReview } from "@workspace/calendar-client/use-mail-trust-review";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  BottomSheet,
  BottomSheetHeader,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import {
  SheetScroll,
  SheetSection,
  SheetMessage,
  SheetButton,
  SheetSwitchItem,
} from "@workspace/native-core/components/sheet/SheetSections";
import { mailTrustReviewBridge } from "../../lib/mail/mail-trust";

export function MailTrustReview() {
  if (!MAIL_KEY_CONTINUITY_ENABLED) return null;
  return <ActiveMailTrustReview />;
}
function ActiveMailTrustReview() {
  const { user } = useAuth();
  const review = useMailTrustReview(mailTrustReviewBridge, user?.id ?? null);
  if (!review.problem) return null;
  return (
    <MailTrustReviewDrawer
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
export function MailTrustReviewDrawer({ problem, settle }: ReviewProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const { theme } = useTheme();
  const review = mailTrustReviewContent(problem, confirmReset);
  return (
    <BottomSheet visible onDismiss={() => settle("cancel")}>
      <BottomSheetHeader>
        <BottomSheetTitle>{review.title}</BottomSheetTitle>
      </BottomSheetHeader>
      <SheetScroll>
        <SheetSection>
          <SheetMessage text={review.description} />
        </SheetSection>
        {confirmReset ? (
          <SheetSection>
            <SheetSwitchItem
              label="I understand all saved correspondent keys will be forgotten"
              value={resetAcknowledged}
              onValueChange={setResetAcknowledged}
            />
          </SheetSection>
        ) : (
          <>
            {review.facts.map(({ label, value, fingerprint }) => (
              <SheetSection key={label} title={label}>
                {fingerprint ? (
                  <Fingerprint value={value} />
                ) : (
                  <Text style={createStyles(theme).address} selectable>
                    {value}
                  </Text>
                )}
              </SheetSection>
            ))}
            <SheetSection>
              <SheetMessage text={review.notice} />
            </SheetSection>
            <MailTrustPinRemoval problem={problem} settle={settle} />
          </>
        )}
        <SheetSection>
          {confirmReset ? (
            <SheetButton
              label="Reset saved key history"
              variant="destructive"
              disabled={!resetAcknowledged}
              onPress={() => settle("reset")}
            />
          ) : (
            <>
              {review.approve ? (
                <SheetButton label={review.approve} onPress={() => settle("approve")} />
              ) : null}
              {review.retry ? (
                <SheetButton label="Retry" variant="secondary" onPress={() => settle("retry")} />
              ) : null}
              {review.reset ? (
                <SheetButton label="Reset key history…" variant="secondary" onPress={() => setConfirmReset(true)} />
              ) : null}
            </>
          )}
          <SheetButton
            label="Cancel"
            variant="secondary"
            onPress={() => settle("cancel")}
          />
        </SheetSection>
      </SheetScroll>
    </BottomSheet>
  );
}
function Fingerprint({ value }: { value: string }) {
  const { theme } = useTheme();
  return (
    <Text
      style={createStyles(theme).fingerprint}
      textBreakStrategy="balanced"
      selectable
    >
      {mailTrustReviewFingerprint(value)}
    </Text>
  );
}
function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    address: {
      paddingHorizontal: theme.spacing["1"],
      fontWeight: "500",
      color: theme.colors.foreground,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
    },
    fingerprint: {
      paddingHorizontal: theme.spacing["1"],
      color: theme.colors.foreground,
      fontFamily: theme.typography.fontFamily.mono,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      writingDirection: "ltr",
    },
  });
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
      <SheetSection title="Remove one saved key">
        <SheetMessage
          text={`This forgets only the saved key for ${selected.email}. Compare that person's fingerprint through another trusted channel before sending to them again.`}
        />
        <Fingerprint value={selected.fingerprint} />
        <SheetButton
          label="Remove selected saved key"
          variant="destructive"
          onPress={() => settle({ kind: "remove", ...selected })}
        />
        <SheetButton
          label="Choose another saved key"
          variant="secondary"
          onPress={() => setSelected(null)}
        />
      </SheetSection>
    );
  return (
    <SheetSection title="Make room for a new key">
      <SheetMessage text="Remove one saved key to make room. Every other saved key will be kept." />
      {problem.removablePins.map((pin) => (
        <SheetButton
          key={pin.email}
          label={`Select ${pin.email}`}
          variant="secondary"
          onPress={() => setSelected(pin)}
        />
      ))}
    </SheetSection>
  );
}
