import { useState } from "react";
import {
  listMailSenders,
  parsePlusSenderInput,
  plusSenderBase,
  PLUS_SENDER_LABELS,
} from "@workspace/calendar-core";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import {
  BottomSheet,
  BottomSheetHeader,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import {
  SheetButton,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";

type ComposeIdentitySheetProps = {
  visible: boolean;
  identities: JmapIdentity[];
  /** The message being answered, whose plus addresses are offered too. */
  message: JmapEmailMessage | null;
  selectedIdentityId: string | null;
  onSelect: (identityId: string) => void;
  onDismiss: () => void;
};

/** The addresses this account can send from, and a field for a plus address. */
export function ComposeIdentitySheet({
  visible,
  identities,
  message,
  selectedIdentityId,
  onSelect,
  onDismiss,
}: ComposeIdentitySheetProps) {
  const plusBase = plusSenderBase(identities, selectedIdentityId);
  return (
    <BottomSheet visible={visible} onDismiss={onDismiss} snapPoints={[0.6]}>
      <BottomSheetHeader>
        <BottomSheetTitle>Send from</BottomSheetTitle>
      </BottomSheetHeader>
      <SheetScroll>
        <SheetGroup>
          {listMailSenders(identities, selectedIdentityId, message).map((sender) => {
            const selected = sender.id === selectedIdentityId;
            return (
              <SheetItem
                key={sender.id}
                label={sender.email}
                detail={sender.name?.trim() || undefined}
                checked={selected}
                onPress={() => onSelect(sender.id)}
                accessibilityState={{ selected }}
              />
            );
          })}
        </SheetGroup>
        {visible && plusBase ? <PlusSenderForm key={plusBase.id} base={plusBase} onSelect={onSelect} /> : null}
      </SheetScroll>
    </BottomSheet>
  );
}

function PlusSenderForm({ base, onSelect }: { base: JmapIdentity; onSelect: (senderId: string) => void }) {
  const [tag, setTag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [localPart, domain] = base.email.split("@");
  const use = () => {
    const parsed = parsePlusSenderInput(base, tag);
    if (parsed.error === undefined) onSelect(parsed.senderId);
    else setError(parsed.error);
  };
  return (
    <SheetSection
      title={PLUS_SENDER_LABELS.title}
      footer={`${localPart}+${tag.trim().toLowerCase() || PLUS_SENDER_LABELS.placeholder}@${domain}. ${PLUS_SENDER_LABELS.help}`}
    >
      <SheetGroup>
        <SheetTextField
          value={tag}
          onChangeText={(value) => {
            setTag(value);
            setError(null);
          }}
          placeholder={PLUS_SENDER_LABELS.placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={use}
          accessibilityLabel={PLUS_SENDER_LABELS.title}
          testID="compose-plus-tag"
        />
      </SheetGroup>
      {error ? <SheetMessage tone="destructive" text={error} /> : null}
      <SheetButton label={PLUS_SENDER_LABELS.use} variant="secondary" onPress={use} />
    </SheetSection>
  );
}
