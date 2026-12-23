"use client";

import { type ReactElement, type RefObject, useId, useRef, useState } from "react";
import {
  ConfirmationDialogContent,
  Dialog,
  DialogTrigger,
} from "@workspace/ui/components/ui/dialog";
import { DELETE_ACCOUNT_NOTICE } from "@workspace/calendar-core/product-info";
import { getAccountSettingsErrorMessage } from "@/components/command-palette/account-settings-utils";
import { PALETTE_INPUT_CLASS } from "@/components/command-palette/palette-styles";
import {
  PaletteButton,
  PaletteField,
  PaletteFieldError,
} from "@/components/command-palette/palette-ui";

type DeleteAccount = (password: string) => Promise<void>;

/** A dialog and not a toast: settings is a modal dialog, whose focus trap keeps the keyboard out of the toaster. */
export function DeleteAccountDialog({
  onConfirm,
  children,
}: {
  /** A rejection keeps the dialog open and shows its message under the field. */
  onConfirm: DeleteAccount;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const deleteAccount: DeleteAccount = async (password) => {
    setPending(true);
    await onConfirm(password).finally(() => setPending(false));
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => setOpen(next || pending)}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DeleteAccountPrompt
        pending={pending}
        deleteAccount={deleteAccount}
        onCancel={() => setOpen(false)}
      />
    </Dialog>
  );
}

function DeleteAccountPrompt({
  pending,
  deleteAccount,
  onCancel,
}: {
  pending: boolean;
  deleteAccount: DeleteAccount;
  onCancel: () => void;
}) {
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <ConfirmationDialogContent
      title="Delete your account?"
      description={DELETE_ACCOUNT_NOTICE}
      details={
        <DeleteAccountForm
          id={formId}
          inputRef={inputRef}
          pending={pending}
          deleteAccount={deleteAccount}
        />
      }
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        inputRef.current?.focus();
      }}
    >
      <PaletteButton variant="secondary" disabled={pending} onClick={onCancel}>
        Cancel
      </PaletteButton>
      <PaletteButton
        type="submit"
        form={formId}
        variant="destructive"
        loading={pending}
      >
        Delete account
      </PaletteButton>
    </ConfirmationDialogContent>
  );
}

/** Mounted only while the dialog is open, so a password never outlives it. */
function DeleteAccountForm({
  id,
  inputRef,
  pending,
  deleteAccount,
}: {
  id: string;
  inputRef: RefObject<HTMLInputElement | null>;
  pending: boolean;
  deleteAccount: DeleteAccount;
}) {
  const inputId = `${id}-password`;
  const errorId = `${id}-error`;
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();

  const refuse = (message: string) => {
    setError(message);
    inputRef.current?.focus();
  };

  return (
    <form
      id={id}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (pending) return;
        if (!password) {
          refuse("Enter your password.");
          return;
        }
        deleteAccount(password).catch((reason: unknown) =>
          refuse(getAccountSettingsErrorMessage(reason)),
        );
      }}
    >
      <PaletteField label="Current password" htmlFor={inputId}>
        <input
          ref={inputRef}
          id={inputId}
          type="password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            setError(undefined);
          }}
          autoComplete="current-password"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          readOnly={pending}
          className={PALETTE_INPUT_CLASS}
        />
        <div role="alert">
          <PaletteFieldError id={errorId} message={error} />
        </div>
      </PaletteField>
    </form>
  );
}
