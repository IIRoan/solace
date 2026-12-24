import React, { useState } from "react";
import { Alert, StyleSheet, type TextStyle } from "react-native";
import * as Clipboard from "expo-clipboard";
import {
  MASKED_ADDRESS_EXPIRY_OPTIONS,
  MASKED_ADDRESS_LABELS,
  MASKED_ADDRESS_LIMITS,
  MASKED_ADDRESSES_DESCRIPTION,
  MASKED_ADDRESSES_RECEIVE_ONLY,
  maskedAddressErrorMessage,
  maskedAddressStatus,
  maskedAddressStatusLabel,
  maskedAddressTitle,
  newClientEntityId,
  validateMaskedAddressDraft,
  type MaskedAddress,
  type MaskedAddressDraft,
  type MaskedAddressExpiry,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  SettingsPage,
  useSettingsBack,
  useSettingsNavigator,
} from "@workspace/native-core/components/settings/SettingsPage";
import { SheetSubPage } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetSwitchItem,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useMaskedAddresses } from "@/hooks/use-masked-addresses";
import { MASKED_ADDRESS_PREFIX, NEW_MASKED_ADDRESS_PAGE } from "@/lib/mail/mail-settings-pages";

const EMPTY_DRAFT: MaskedAddressDraft = { label: "", note: "" };

type MaskedAddresses = ReturnType<typeof useMaskedAddresses>;

export function MaskedAddressesSettingsContent() {
  const state = useMaskedAddresses();
  const timezone = useUserTimezone();
  const navigate = useSettingsNavigator();
  const { addresses } = state;

  if (state.loading) {
    return (
      <SettingsPage title={MASKED_ADDRESS_LABELS.title}>
        <SheetCenteredState loading message={MASKED_ADDRESS_LABELS.loading} />
      </SettingsPage>
    );
  }
  if (state.loadFailed) {
    return (
      <SettingsPage title={MASKED_ADDRESS_LABELS.title}>
        <LoadError title={MASKED_ADDRESS_LABELS.loadFailed} onRetry={state.retry} />
      </SettingsPage>
    );
  }
  return (
    <SettingsPage title={MASKED_ADDRESS_LABELS.title}>
      <SheetScroll>
        <SheetSection
          title="Your addresses"
          footer={`${addresses.length === 0 ? `${MASKED_ADDRESS_LABELS.empty} ` : ""}${MASKED_ADDRESSES_DESCRIPTION} ${MASKED_ADDRESSES_RECEIVE_ONLY}`}
        >
          {addresses.length > 0 ? (
            <SheetGroup>
              {addresses.map((address) => (
                <SheetItem
                  key={address.id}
                  icon="at-sign"
                  label={maskedAddressTitle(address)}
                  detail={`${maskedAddressStatusLabel(address, state.now, timezone)}\n${address.email}`}
                  chevron
                  onPress={() => navigate(`${MASKED_ADDRESS_PREFIX}${address.id}`)}
                />
              ))}
            </SheetGroup>
          ) : null}
        </SheetSection>
        <SheetButton
          label={MASKED_ADDRESS_LABELS.create}
          icon="plus"
          variant="secondary"
          onPress={() => navigate(NEW_MASKED_ADDRESS_PAGE)}
        />
      </SheetScroll>
    </SettingsPage>
  );
}

/** A new address, which becomes that address's own page once the server has made it. */
export function MaskedAddressPage({ pageId }: { pageId: string }) {
  const state = useMaskedAddresses();
  const [createdId, setCreatedId] = useState<string | null>(null);
  const openId = pageId === NEW_MASKED_ADDRESS_PAGE ? createdId : pageId.slice(MASKED_ADDRESS_PREFIX.length);
  const address = state.addresses.find((entry) => entry.id === openId);
  return (
    <SheetSubPage
      title={address ? maskedAddressTitle(address) : MASKED_ADDRESS_LABELS.create}
      backLabel="Back to masked addresses"
    >
      {address ? (
        <MaskedAddressDetails key={address.id} address={address} state={state} />
      ) : createdId && state.outdated ? (
        <LoadError title={MASKED_ADDRESS_LABELS.createdNotLoaded} onRetry={state.retry} />
      ) : openId ? (
        <SheetCenteredState loading={state.loading} message={state.loading ? MASKED_ADDRESS_LABELS.loading : MASKED_ADDRESS_LABELS.missing} />
      ) : (
        <NewMaskedAddressForm state={state} onCreated={setCreatedId} />
      )}
    </SheetSubPage>
  );
}

function MaskedAddressFields({
  draft,
  submitted,
  onChange,
}: {
  draft: MaskedAddressDraft;
  submitted: boolean;
  onChange: (draft: MaskedAddressDraft) => void;
}) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const errors = submitted ? validateMaskedAddressDraft(draft) : {};
  return (
    <>
      <SheetSection title={MASKED_ADDRESS_LABELS.label}>
        <SheetGroup>
          <SheetTextField
            value={draft.label}
            onChangeText={(label) => onChange({ ...draft, label })}
            placeholder={MASKED_ADDRESS_LABELS.labelPlaceholder}
            maxLength={MASKED_ADDRESS_LIMITS.label}
            accessibilityLabel={MASKED_ADDRESS_LABELS.label}
            testID="masked-address-label"
          />
        </SheetGroup>
        {errors.label ? <SheetMessage tone="destructive" text={errors.label} /> : null}
      </SheetSection>
      <SheetSection title={MASKED_ADDRESS_LABELS.note}>
        <SheetGroup>
          <SheetTextField
            value={draft.note}
            onChangeText={(note) => onChange({ ...draft, note })}
            placeholder={MASKED_ADDRESS_LABELS.notePlaceholder}
            multiline
            maxLength={MASKED_ADDRESS_LIMITS.note}
            style={styles.note}
            accessibilityLabel={MASKED_ADDRESS_LABELS.note}
          />
        </SheetGroup>
        {errors.note ? <SheetMessage tone="destructive" text={errors.note} /> : null}
      </SheetSection>
    </>
  );
}

function NewMaskedAddressForm({ state, onCreated }: { state: MaskedAddresses; onCreated: (id: string) => void }) {
  const { toast } = useToast();
  const [id] = useState(newClientEntityId);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [expiry, setExpiry] = useState<MaskedAddressExpiry>("never");
  const [submitted, setSubmitted] = useState(false);

  const create = () => {
    setSubmitted(true);
    if (Object.keys(validateMaskedAddressDraft(draft)).length > 0) return;
    state.create({ ...draft, id, expiry }).then(onCreated, (error: unknown) =>
      toast(maskedAddressErrorMessage(error, MASKED_ADDRESS_LABELS.createFailed), "error"),
    );
  };

  return (
    <SheetScroll>
      <MaskedAddressFields draft={draft} submitted={submitted} onChange={setDraft} />
      <SheetSection title={MASKED_ADDRESS_LABELS.expires} footer={MASKED_ADDRESS_LABELS.expiresDetail}>
        <SheetGroup>
          {MASKED_ADDRESS_EXPIRY_OPTIONS.map((option) => (
            <SheetItem
              key={option.value}
              label={option.label}
              checked={option.value === expiry}
              onPress={() => setExpiry(option.value)}
              accessibilityState={{ selected: option.value === expiry }}
            />
          ))}
        </SheetGroup>
      </SheetSection>
      <SheetButton label="Create address" onPress={create} pending={state.creating} />
    </SheetScroll>
  );
}

function MaskedAddressDetails({ address, state }: { address: MaskedAddress; state: MaskedAddresses }) {
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const back = useSettingsBack();
  // Edits are told apart from what was here on opening, whatever a later refresh brings.
  const [opened] = useState(address);
  const [draft, setDraft] = useState<MaskedAddressDraft>(opened.details ?? EMPTY_DRAFT);
  const [submitted, setSubmitted] = useState(false);
  const expired = maskedAddressStatus(address, state.now) === "expired";
  const saveFailed = (error: unknown) =>
    toast(maskedAddressErrorMessage(error, MASKED_ADDRESS_LABELS.saveFailed), "error");

  const copy = () => {
    Clipboard.setStringAsync(address.email).then(
      () => toast(MASKED_ADDRESS_LABELS.copied, "success"),
      () => toast(MASKED_ADDRESS_LABELS.copyFailed, "error"),
    );
  };
  const save = () => {
    setSubmitted(true);
    if (Object.keys(validateMaskedAddressDraft(draft)).length > 0) return;
    state.updateDetails({ address: opened, draft }).then(back, saveFailed);
  };
  const remove = () =>
    state.remove(address.id).then(back, () => toast(MASKED_ADDRESS_LABELS.deleteFailed, "error"));
  const confirmDelete = () =>
    Alert.alert(MASKED_ADDRESS_LABELS.deleteTitle, MASKED_ADDRESS_LABELS.deleteDetail, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: remove },
    ]);

  return (
    <SheetScroll>
      <SheetSection footer={MASKED_ADDRESSES_RECEIVE_ONLY}>
        <SheetGroup>
          <SheetItem
            label={address.email}
            detail={maskedAddressStatusLabel(address, state.now, timezone)}
            accessory="copy"
            onPress={copy}
            accessibilityLabel={`Copy ${address.email}`}
          />
          <SheetSwitchItem
            label={MASKED_ADDRESS_LABELS.receive}
            detail={expired ? MASKED_ADDRESS_LABELS.expiredDetail : MASKED_ADDRESS_LABELS.receiveDetail}
            value={address.enabled && !expired}
            disabled={expired}
            onValueChange={(enabled) => {
              state.setEnabled({ id: address.id, enabled }).catch(saveFailed);
            }}
          />
        </SheetGroup>
      </SheetSection>
      {opened.details ? (
        <>
          <MaskedAddressFields draft={draft} submitted={submitted} onChange={setDraft} />
          <SheetButton label="Save" onPress={save} pending={state.saving} />
        </>
      ) : (
        <SheetMessage text={MASKED_ADDRESS_LABELS.unreadable} />
      )}
      <SheetButton label="Delete address" variant="destructive" onPress={confirmDelete} pending={state.removing} />
    </SheetScroll>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    note: {
      minHeight: theme.spacing["10"] * 2,
      textAlignVertical: "top",
    } satisfies TextStyle,
  });
}
