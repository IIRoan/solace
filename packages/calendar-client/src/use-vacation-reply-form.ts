import { useState } from "react";
import {
  vacationFormToUpdate,
  validateVacationForm,
  type MailVacationForm,
  type VacationResponseUpdate,
} from "@workspace/calendar-core";

/** The auto-reply form of both mail apps; `save` answers false while the form still has an error. */
export function useVacationReplyForm(
  stored: MailVacationForm,
  timezone: string | null | undefined,
  onSave: (update: VacationResponseUpdate) => Promise<void>,
) {
  const [edits, setEdits] = useState<Partial<MailVacationForm>>({});
  const [submitted, setSubmitted] = useState(false);
  // A later read of the stored reply fills in only the fields the user has not touched.
  const form = { ...stored, ...edits };

  return {
    form,
    error: submitted ? validateVacationForm(form) : null,
    patch: (next: Partial<MailVacationForm>) => setEdits((current) => ({ ...current, ...next })),
    save: async () => {
      setSubmitted(true);
      if (validateVacationForm(form)) return false;
      await onSave(vacationFormToUpdate(form, timezone));
      // Unless something was typed since, the form follows the stored reply again.
      setEdits((current) => (current === edits ? {} : current));
      return true;
    },
  };
}
