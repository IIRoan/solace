"use client";

import { useId, useState } from "react";
import { Copy } from "lucide-react";
import {
  MASKED_ADDRESS_EXPIRY_OPTIONS,
  MASKED_ADDRESS_LABELS,
  MASKED_ADDRESSES_DESCRIPTION,
  MASKED_ADDRESSES_RECEIVE_ONLY,
  maskedAddressErrorMessage,
  maskedAddressStatus,
  maskedAddressStatusLabel,
  maskedAddressTitle,
  newClientEntityId,
  resolveTimezone,
  validateMaskedAddressDraft,
  type MaskedAddress,
  type MaskedAddressDraft,
  type MaskedAddressExpiry,
} from "@workspace/calendar-core";
import type { MaskedAddressesState } from "@workspace/calendar-client/use-masked-addresses";
import { Textarea } from "@workspace/ui/components/ui/textarea";
import { toast } from "@workspace/ui/lib/toast";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { useMaskedAddresses } from "@/hooks/use-masked-addresses";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import {
  PaletteButton,
  PaletteEmptyState,
  PaletteField,
  PaletteFieldError,
  PaletteFormActions,
  PaletteNavRow,
  PaletteSection,
  PaletteSelect,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import {
  PALETTE_INPUT_CLASS,
  PALETTE_TEXTAREA_CLASS,
} from "@/components/command-palette/palette-styles";
import { confirmActionToast } from "@/components/settings/settings-confirm-toast";

const NEW_ADDRESS = "new";
const EMPTY_DRAFT: MaskedAddressDraft = { label: "", note: "" };

async function copyAddress(email: string) {
  try {
    await navigator.clipboard.writeText(email);
    toast.success(MASKED_ADDRESS_LABELS.copied);
  } catch {
    toast.error(MASKED_ADDRESS_LABELS.copyFailed);
  }
}

export function MaskedAddressesPanel({
  goBack,
  connection,
  userId,
  timezone,
}: {
  goBack: () => void;
  connection: MailConnection | null;
  userId: string | null;
  timezone?: string | null;
}) {
  const state = useMaskedAddresses(connection, userId);
  const [openId, setOpenId] = useState<string | null>(null);
  const zone = resolveTimezone(timezone);
  const open = state.addresses.find((address) => address.id === openId);

  if (openId === NEW_ADDRESS) {
    return (
      <PaletteView
        title={MASKED_ADDRESS_LABELS.create}
        subtitle={MASKED_ADDRESSES_RECEIVE_ONLY}
        backLabel={MASKED_ADDRESS_LABELS.title}
        onBack={() => setOpenId(null)}
      >
        <NewMaskedAddressForm state={state} onCreated={setOpenId} onCancel={() => setOpenId(null)} />
      </PaletteView>
    );
  }
  if (open) {
    return (
      <PaletteView
        title={maskedAddressTitle(open)}
        subtitle={MASKED_ADDRESSES_RECEIVE_ONLY}
        backLabel={MASKED_ADDRESS_LABELS.title}
        onBack={() => setOpenId(null)}
      >
        <MaskedAddressDetails
          key={open.id}
          address={open}
          state={state}
          status={maskedAddressStatusLabel(open, state.now, zone)}
          onClose={() => setOpenId(null)}
        />
      </PaletteView>
    );
  }
  if (openId && state.outdated) {
    return (
      <PaletteView title={MASKED_ADDRESS_LABELS.title} onBack={() => setOpenId(null)}>
        <MaskedAddressesLoadError message={MASKED_ADDRESS_LABELS.createdNotLoaded} state={state} />
      </PaletteView>
    );
  }
  return (
    <PaletteView
      title={MASKED_ADDRESS_LABELS.title}
      subtitle={`${MASKED_ADDRESSES_DESCRIPTION} ${MASKED_ADDRESSES_RECEIVE_ONLY}`}
      onBack={goBack}
    >
      <MaskedAddressList state={state} timezone={zone} onOpen={setOpenId} />
    </PaletteView>
  );
}

function MaskedAddressesLoadError({ message, state }: { message: string; state: MaskedAddressesState }) {
  return (
    <PaletteEmptyState>
      <p role="alert">{message}</p>
      <PaletteButton onClick={() => state.reload()}>Try again</PaletteButton>
    </PaletteEmptyState>
  );
}

function MaskedAddressList({
  state,
  timezone,
  onOpen,
}: {
  state: MaskedAddressesState;
  timezone: string;
  onOpen: (id: string) => void;
}) {
  if (state.loading) return <PaletteEmptyState>{MASKED_ADDRESS_LABELS.loading}</PaletteEmptyState>;
  if (state.loadFailed) return <MaskedAddressesLoadError message={MASKED_ADDRESS_LABELS.loadFailed} state={state} />;
  return (
    <>
      <PaletteSection>
        <PaletteNavRow label={MASKED_ADDRESS_LABELS.create} onClick={() => onOpen(NEW_ADDRESS)} />
      </PaletteSection>
      {state.addresses.length === 0 ? (
        <PaletteEmptyState>{MASKED_ADDRESS_LABELS.empty}</PaletteEmptyState>
      ) : (
        <PaletteSection label="Your addresses">
          {state.addresses.map((address) => (
            <PaletteNavRow
              key={address.id}
              label={maskedAddressTitle(address)}
              description={address.email}
              value={maskedAddressStatusLabel(address, state.now, timezone)}
              muted={maskedAddressStatus(address, state.now) !== "on"}
              onClick={() => onOpen(address.id)}
            />
          ))}
        </PaletteSection>
      )}
    </>
  );
}

function MaskedAddressFields({
  id,
  draft,
  submitted,
  onChange,
}: {
  id: string;
  draft: MaskedAddressDraft;
  submitted: boolean;
  onChange: (draft: MaskedAddressDraft) => void;
}) {
  const errors = submitted ? validateMaskedAddressDraft(draft) : {};
  return (
    <>
      <PaletteField label={MASKED_ADDRESS_LABELS.label} htmlFor={`${id}-label`}>
        <input
          id={`${id}-label`}
          type="text"
          value={draft.label}
          placeholder={MASKED_ADDRESS_LABELS.labelPlaceholder}
          autoComplete="off"
          onChange={(event) => onChange({ ...draft, label: event.target.value })}
          className={PALETTE_INPUT_CLASS}
          aria-invalid={errors.label ? true : undefined}
          aria-describedby={errors.label ? `${id}-label-error` : undefined}
        />
        <PaletteFieldError id={`${id}-label-error`} message={errors.label} />
      </PaletteField>
      <PaletteField label={MASKED_ADDRESS_LABELS.note} htmlFor={`${id}-note`}>
        <Textarea
          id={`${id}-note`}
          value={draft.note}
          rows={3}
          placeholder={MASKED_ADDRESS_LABELS.notePlaceholder}
          onChange={(event) => onChange({ ...draft, note: event.target.value })}
          className={PALETTE_TEXTAREA_CLASS}
          aria-invalid={errors.note ? true : undefined}
          aria-describedby={errors.note ? `${id}-note-error` : undefined}
        />
        <PaletteFieldError id={`${id}-note-error`} message={errors.note} />
      </PaletteField>
    </>
  );
}

function NewMaskedAddressForm({
  state,
  onCreated,
  onCancel,
}: {
  state: MaskedAddressesState;
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [addressId] = useState(newClientEntityId);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [expiry, setExpiry] = useState<MaskedAddressExpiry>("never");
  const [submitted, setSubmitted] = useState(false);

  const create = () => {
    setSubmitted(true);
    if (state.creating || Object.keys(validateMaskedAddressDraft(draft)).length > 0) return;
    state.create({ ...draft, id: addressId, expiry }).then(onCreated, (error: unknown) =>
      toast.error(maskedAddressErrorMessage(error, MASKED_ADDRESS_LABELS.createFailed)),
    );
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        create();
      }}
    >
      <MaskedAddressFields id={id} draft={draft} submitted={submitted} onChange={setDraft} />
      <PaletteField
        label={MASKED_ADDRESS_LABELS.expires}
        htmlFor={`${id}-expires`}
        hint={MASKED_ADDRESS_LABELS.expiresDetail}
      >
        <PaletteSelect
          id={`${id}-expires`}
          label={MASKED_ADDRESS_LABELS.expires}
          value={expiry}
          options={MASKED_ADDRESS_EXPIRY_OPTIONS}
          onValueChange={setExpiry}
        />
      </PaletteField>
      <PaletteFormActions>
        <PaletteButton variant="ghost" onClick={onCancel}>
          Cancel
        </PaletteButton>
        <PaletteButton type="submit" variant="primary" loading={state.creating}>
          Create address
        </PaletteButton>
      </PaletteFormActions>
    </form>
  );
}

function MaskedAddressDetails({
  address,
  state,
  status,
  onClose,
}: {
  address: MaskedAddress;
  state: MaskedAddressesState;
  status: string;
  onClose: () => void;
}) {
  const id = useId();
  // Edits are told apart from what was here on opening, whatever a later refresh brings.
  const [opened] = useState(address);
  const [draft, setDraft] = useState<MaskedAddressDraft>(opened.details ?? EMPTY_DRAFT);
  const [submitted, setSubmitted] = useState(false);
  const expired = maskedAddressStatus(address, state.now) === "expired";
  const saveFailed = (error: unknown) =>
    toast.error(maskedAddressErrorMessage(error, MASKED_ADDRESS_LABELS.saveFailed));

  const save = () => {
    setSubmitted(true);
    if (state.saving || Object.keys(validateMaskedAddressDraft(draft)).length > 0) return;
    state.updateDetails({ address: opened, draft }).then(onClose, saveFailed);
  };
  const confirmDelete = () =>
    confirmActionToast({
      id: `delete-masked-address-${address.id}`,
      title: MASKED_ADDRESS_LABELS.deleteTitle,
      description: MASKED_ADDRESS_LABELS.deleteDetail,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () =>
        state.remove(address.id).then(onClose, () => {
          toast.error(MASKED_ADDRESS_LABELS.deleteFailed);
        }),
    });

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <PaletteSection>
        <PaletteSettingRow
          label={<span className="[overflow-wrap:anywhere] select-all">{address.email}</span>}
          description={status}
        >
          <PaletteButton
            onClick={() => {
              copyAddress(address.email).catch(() => undefined);
            }}
          >
            <Copy aria-hidden className="size-3.5" />
            Copy
          </PaletteButton>
        </PaletteSettingRow>
        <SettingToggleRow
          label={MASKED_ADDRESS_LABELS.receive}
          description={expired ? MASKED_ADDRESS_LABELS.expiredDetail : MASKED_ADDRESS_LABELS.receiveDetail}
          checked={address.enabled && !expired}
          disabled={expired}
          onToggle={() => {
            state.setEnabled({ id: address.id, enabled: !address.enabled }).catch(saveFailed);
          }}
        />
      </PaletteSection>
      <div className="mt-3">
        {opened.details ? (
          <MaskedAddressFields id={id} draft={draft} submitted={submitted} onChange={setDraft} />
        ) : (
          <p className="py-2 text-[13px] leading-[1.35] text-muted-foreground">
            {MASKED_ADDRESS_LABELS.unreadable}
          </p>
        )}
      </div>
      <PaletteFormActions>
        <PaletteButton variant="destructive" className="mr-auto" loading={state.removing} onClick={confirmDelete}>
          Delete
        </PaletteButton>
        {opened.details ? (
          <PaletteButton type="submit" variant="primary" loading={state.saving}>
            Save
          </PaletteButton>
        ) : null}
      </PaletteFormActions>
    </form>
  );
}
