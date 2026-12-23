"use client";

import { Fragment, useEffect, useId, useReducer, useState } from "react";
import { Copy, Download, Printer } from "lucide-react";
import {
  RECOVERY_KEY_ONCE_NOTICE,
  RECOVERY_KIT_NOTICE,
  RECOVERY_KIT_RENEWAL_NOTICE,
} from "@workspace/calendar-core/product-info";
import { Checkbox } from "@workspace/ui/components/ui/checkbox";
import {
  ConfirmationDialogContent,
  Dialog,
  DialogTrigger,
} from "@workspace/ui/components/ui/dialog";
import { toast } from "@workspace/ui/lib/toast";
import { useRecoveryKit } from "@/hooks/use-recovery-kit";
import { focusPassword } from "@/lib/focus-password";
import { confirmActionToast } from "@/components/settings/settings-confirm-toast";
import { getAccountSettingsErrorMessage } from "./account-settings-utils";
import {
  PaletteButton,
  PaletteField,
  PaletteFormActions,
  PaletteSettingRow,
} from "./palette-ui";
import { PALETTE_INPUT_CLASS } from "./palette-styles";

type KitState =
  | {
      stage: "password";
      password: string;
      pending: boolean;
      error: string | null;
    }
  | {
      stage: "shown";
      recoveryKey: string;
      saved: boolean;
    };

type PasswordState = Extract<KitState, { stage: "password" }>;

/** `creating` and `shown` hold a key that closing would lose for good. */
export type RecoveryKitStage = "password" | "creating" | "shown";

type KitAction =
  | { type: "password"; value: string }
  | { type: "submit" }
  | { type: "fail"; text: string }
  | { type: "created"; recoveryKey: string }
  | { type: "saved"; value: boolean };

const PASSWORD: PasswordState = {
  stage: "password",
  password: "",
  pending: false,
  error: null,
};

function reducer(state: KitState, action: KitAction): KitState {
  switch (action.type) {
    case "password":
      return state.stage === "password"
        ? { ...state, password: action.value, error: null }
        : state;
    case "submit":
      return state.stage === "password"
        ? { ...state, pending: true, error: null }
        : state;
    case "fail":
      return state.stage === "password"
        ? {
            ...state,
            pending: false,
            error: action.text,
          }
        : state;
    case "created":
      return {
        stage: "shown",
        recoveryKey: action.recoveryKey,
        saved: false,
      };
    case "saved":
      return state.stage === "shown"
        ? { ...state, saved: action.value }
        : state;
  }
}

function kitText(recoveryKey: string): string {
  return `Solace recovery kit\n\n${recoveryKey}\n\n${RECOVERY_KIT_NOTICE}\n`;
}

/** Hands the key to the browser's save dialog; nothing is written by the app itself. */
function downloadKit(recoveryKey: string) {
  const url = URL.createObjectURL(
    new Blob([kitText(recoveryKey)], { type: "text/plain" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "solace-recovery-kit.txt";
  link.click();
  URL.revokeObjectURL(url);
}

/** A print-only sheet over the page for one print, so nothing else of the app reaches the paper. */
function printKit(recoveryKey: string) {
  const sheet = document.createElement("div");
  sheet.className =
    "fixed inset-0 z-[2147483647] hidden flex-col items-center justify-center gap-4 bg-background p-12 text-foreground print:flex";
  const lines: [string, string][] = [
    ["text-2xl font-semibold", "Solace recovery kit"],
    ["font-mono text-2xl tracking-wide", recoveryKey],
    ["max-w-md text-center text-sm", RECOVERY_KIT_NOTICE],
  ];
  for (const [className, text] of lines) {
    const line = document.createElement("p");
    line.className = className;
    line.textContent = text;
    sheet.append(line);
  }
  document.body.append(sheet);
  window.addEventListener("afterprint", () => sheet.remove(), { once: true });
  window.print();
}

function formatSavedDate(createdAt?: string | Date | null): string {
  if (!createdAt) return "Saved";
  const parsed = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return "Saved";
  return `Saved ${parsed.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
  })}`;
}

function statusText(
  status: ReturnType<typeof useRecoveryKit>["status"],
): string {
  if (status.isPending) return "Checking…";
  if (status.isError) return "Unable to check. Try again later.";
  if (status.data.requiresRenewal) return RECOVERY_KIT_RENEWAL_NOTICE;
  if (!status.data.exists)
    return "Not set up. Without one, a forgotten password needs support.";
  return `${formatSavedDate(status.data.createdAt)} · The only way back in without your password`;
}

/** Creating the kit removed the field that had focus, so a screen reader is taken to what replaced it. */
function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

function ShownKit({
  recoveryKey,
  saved,
  dispatch,
  onDone,
}: {
  recoveryKey: string;
  saved: boolean;
  dispatch: (action: KitAction) => void;
  onDone: () => void;
}) {
  const copy = () => {
    navigator.clipboard.writeText(recoveryKey).then(
      () => toast.success("Recovery key copied."),
      () =>
        toast.error("Copy failed. Select the key and copy it yourself."),
    );
  };

  return (
    <div className="py-2">
      <h3
        ref={focusOnMount}
        tabIndex={-1}
        className="mb-1.5 text-[13px] font-medium text-muted-foreground"
      >
        Your recovery key
      </h3>
      <p
        aria-label="Recovery key"
        className="select-all rounded-lg bg-muted px-3 py-3 text-center font-mono text-[15px] tracking-wide text-foreground ring-1 ring-inset ring-border/70"
      >
        {recoveryKey.split("-").map((group, index) => (
          <Fragment key={`${index}-${group}`}>
            {index > 0 ? (
              <>
                -<wbr />
              </>
            ) : null}
            {group}
          </Fragment>
        ))}
      </p>
      <p className="mt-2 text-[13px] leading-[1.4] text-muted-foreground">
        {RECOVERY_KIT_NOTICE}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <PaletteButton onClick={copy}>
          <Copy className="size-3.5" aria-hidden="true" />
          Copy
        </PaletteButton>
        <PaletteButton onClick={() => downloadKit(recoveryKey)}>
          <Download className="size-3.5" aria-hidden="true" />
          Download .txt
        </PaletteButton>
        <PaletteButton onClick={() => printKit(recoveryKey)}>
          <Printer className="size-3.5" aria-hidden="true" />
          Print
        </PaletteButton>
      </div>
      <label className="mt-3 flex cursor-pointer items-center gap-2 text-[13px] text-foreground max-md:min-h-11">
        <Checkbox
          checked={saved}
          onCheckedChange={(value) =>
            dispatch({ type: "saved", value: value === true })
          }
          aria-label="I saved my recovery key"
        />
        I saved my recovery key somewhere safe.
      </label>
      <PaletteFormActions>
        <PaletteButton
          variant="primary"
          disabled={!saved}
          onClick={() => {
            onDone();
            toast.success("Recovery kit ready.");
          }}
        >
          Done
        </PaletteButton>
      </PaletteFormActions>
    </div>
  );
}

function KitPasswordForm({
  state,
  replacesKit,
  cancelLabel,
  dispatch,
  onSubmit,
  onCancel,
}: {
  state: PasswordState;
  replacesKit: boolean;
  cancelLabel: string;
  dispatch: (action: KitAction) => void;
  onSubmit: (event: React.FormEvent) => void;
  onCancel: () => void;
}) {
  const fieldId = useId();

  return (
    <form onSubmit={onSubmit}>
      <PaletteField
        label="Current password"
        htmlFor={`${fieldId}-current`}
        hint={
          replacesKit
            ? "A new kit replaces the earlier one, which stops working."
            : undefined
        }
      >
        <input
          id={`${fieldId}-current`}
          type="password"
          value={state.password}
          onChange={(event) =>
            dispatch({ type: "password", value: event.target.value })
          }
          autoComplete="current-password"
          aria-invalid={state.error ? true : undefined}
          disabled={state.pending}
          className={PALETTE_INPUT_CLASS}
        />
        {state.error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {state.error}
          </p>
        ) : null}
      </PaletteField>
      <PaletteFormActions>
        <PaletteButton
          variant="ghost"
          onClick={onCancel}
          disabled={state.pending}
        >
          {cancelLabel}
        </PaletteButton>
        <PaletteButton type="submit" variant="primary" loading={state.pending}>
          Create recovery kit
        </PaletteButton>
      </PaletteFormActions>
    </form>
  );
}

/** Creates a kit behind the current password; the key is shown once and never kept, so its dialog must stay open past the password stage. */
export function RecoveryKitForm({
  cancelLabel,
  onClose,
  onStageChange,
}: {
  cancelLabel: string;
  onClose: () => void;
  onStageChange: (stage: RecoveryKitStage) => void;
}) {
  const { status, create } = useRecoveryKit();
  const [state, dispatch] = useReducer(reducer, PASSWORD);
  const isKeyAtRisk = state.stage === "shown" || state.pending;

  useEffect(() => {
    if (!isKeyAtRisk) return;
    const askBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();
    // The palette's own shortcuts would close it, and this dialog with it.
    const holdShortcuts = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey) event.stopPropagation();
    };
    window.addEventListener("beforeunload", askBeforeLeaving);
    window.addEventListener("keydown", holdShortcuts, { capture: true });
    return () => {
      window.removeEventListener("beforeunload", askBeforeLeaving);
      window.removeEventListener("keydown", holdShortcuts, { capture: true });
    };
  }, [isKeyAtRisk]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (state.stage !== "password") return;
    if (!state.password) {
      dispatch({ type: "fail", text: "Enter your current password." });
      return;
    }
    dispatch({ type: "submit" });
    onStageChange("creating");
    create(state.password).then(
      (recoveryKey) => {
        dispatch({ type: "created", recoveryKey });
        onStageChange("shown");
      },
      (error: unknown) => {
        const message = getAccountSettingsErrorMessage(error);
        dispatch({ type: "fail", text: message });
        onStageChange("password");
        toast.error(message);
      },
    );
  };

  return state.stage === "shown" ? (
    <ShownKit
      recoveryKey={state.recoveryKey}
      saved={state.saved}
      dispatch={dispatch}
      onDone={onClose}
    />
  ) : (
    <KitPasswordForm
      state={state}
      replacesKit={status.data?.exists === true}
      cancelLabel={cancelLabel}
      dispatch={dispatch}
      onSubmit={submit}
      onCancel={onClose}
    />
  );
}

/** The recovery kit row, whose dialog Escape and a click outside close only until a kit is asked for. */
export function RecoveryKitSettings() {
  const { status, remove } = useRecoveryKit();
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<RecoveryKitStage>("password");

  const handleOpenChange = (next: boolean) => {
    if (next) setStage("password");
    else if (stage !== "password") return;
    setOpen(next);
  };

  const removeKit = () => {
    confirmActionToast({
      id: "confirm-remove-recovery-kit",
      title: "Remove recovery kit?",
      description:
        "Without a recovery kit, a forgotten password cannot be reset on your own.",
      confirmLabel: "Remove kit",
      destructive: true,
      onConfirm: async () => {
        try {
          await remove.mutateAsync();
          toast.success("Recovery kit removed.");
        } catch (error: unknown) {
          toast.error(getAccountSettingsErrorMessage(error));
        }
      },
    });
  };

  return (
    <PaletteSettingRow label="Recovery kit" description={statusText(status)}>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogTrigger asChild>
          <PaletteButton
            variant="secondary"
            aria-label={
              status.data?.exists ? "New recovery kit" : "Recovery kit"
            }
          >
            {status.data?.exists ? "New kit" : "Create kit"}
          </PaletteButton>
        </DialogTrigger>
        <ConfirmationDialogContent
          title="Recovery kit"
          description={
            stage === "shown"
              ? RECOVERY_KEY_ONCE_NOTICE
              : "It resets a forgotten password and keeps your encrypted data."
          }
          onOpenAutoFocus={focusPassword}
          details={
            <RecoveryKitForm
              cancelLabel="Cancel"
              onClose={() => setOpen(false)}
              onStageChange={setStage}
            />
          }
        />
      </Dialog>
      {status.data?.exists ? (
        <PaletteButton
          variant="destructive"
          disabled={remove.isPending}
          onClick={removeKit}
        >
          Remove
        </PaletteButton>
      ) : null}
    </PaletteSettingRow>
  );
}
