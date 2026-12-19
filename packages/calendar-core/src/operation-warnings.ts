/** Non-fatal issues from a partially successful mutation; surface them so nothing fails silently. */
export type OperationWarning = {
  code: string;
  message: string;
  /** Optional target, e.g. an email address or resource id. */
  target?: string;
};

/** API payloads that succeeded but may include non-fatal warnings. */
export type WithOperationWarnings<T> = T & {
  warnings?: OperationWarning[];
};

export function getOperationWarnings(
  payload: unknown,
): OperationWarning[] {
  if (!payload || typeof payload !== "object") {
    return [];
  }

  const warnings = (payload as WithOperationWarnings<unknown>).warnings;
  if (!Array.isArray(warnings) || warnings.length === 0) {
    return [];
  }

  return warnings.filter(
    (warning): warning is OperationWarning =>
      !!warning &&
      typeof warning === "object" &&
      typeof warning.message === "string" &&
      warning.message.length > 0,
  );
}

export function getOperationWarningMessages(payload: unknown): string[] {
  return getOperationWarnings(payload).map((warning) => warning.message);
}

export type InviteCreateFeedback = {
  tone: "success" | "warning";
  text: string;
};

/** User-facing copy after a create-invite mutation succeeds. */
export function getInviteCreateFeedback(
  email: string,
  payload: WithOperationWarnings<unknown>,
): InviteCreateFeedback {
  const warningMessages = getOperationWarningMessages(payload);
  if (warningMessages.length === 0) {
    return {
      tone: "success",
      text: `Invite email sent to ${email}.`,
    };
  }

  return {
    tone: "warning",
    text: `Invite created for ${email}. ${warningMessages.join(" ")}`,
  };
}
