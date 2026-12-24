"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import {
  MAIL_SIGNATURE_LIMITS,
  UNDO_SEND_SECONDS_OPTIONS,
  getMailSignatureDefaultId,
} from "@workspace/calendar-core";
import { useMailComposeSettings } from "@/lib/mail/compose-settings";
import type { JmapIdentity } from "@/lib/mail/types";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import { PALETTE_INPUT_CLASS } from "@/components/command-palette/palette-styles";
import {
  PaletteButton,
  PaletteNavRow,
  PaletteSection,
  PaletteSegmentedControl,
  PaletteSelect,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";

const SIGNATURE_POSITION_OPTIONS = [
  { value: "above_quote", label: "Above quoted text" },
  { value: "below_quote", label: "Below quoted text" },
] as const;

const UNDO_SEND_SEGMENTS = UNDO_SEND_SECONDS_OPTIONS.map((option) => ({
  value: String(option.value),
  label: option.value === 0 ? "Off" : `${option.value} s`,
}));

export function MailWritingSettings({
  goBack,
  identities = [],
  onOpenSignatures,
  onOpenTemplates,
}: {
  goBack: () => void;
  identities?: JmapIdentity[];
  onOpenSignatures: () => void;
  onOpenTemplates: () => void;
}) {
  const { settings, updateSettings } = useMailComposeSettings();
  const [newKeyword, setNewKeyword] = useState("");
  const [showKeywords, setShowKeywords] = useState(false);
  const signatures = settings.signatures;
  const templates = settings.templates;

  const signatureDefaultLabel = (signatureId: string) => {
    const matched = identities.find(
      (identity) =>
        getMailSignatureDefaultId(settings.signatureDefaults, identity.id, "newMessage") ===
        signatureId,
    );
    return matched ? `Default for ${matched.email}` : "Not used";
  };

  const templateCountLabel =
    templates.length === 0
      ? "None"
      : templates.length === 1
        ? "1 template"
        : `${templates.length} templates`;

  return (
    <PaletteView
      title="Writing"
      subtitle="How new mail starts and how it leaves."
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label={signatures.length ? "Signatures" : undefined}>
        {signatures.length === 0 ? (
          <PaletteNavRow
            label="Signatures"
            description="Sign-offs for new messages and replies"
            value="None"
            onClick={onOpenSignatures}
          />
        ) : (
          <>
            {signatures.map((signature) => (
              <PaletteNavRow
                key={signature.id}
                label={signature.name}
                description={signature.body.replace(/\s+/g, " ").trim()}
                value={signatureDefaultLabel(signature.id)}
                onClick={onOpenSignatures}
              />
            ))}
            {signatures.length < MAIL_SIGNATURE_LIMITS.count ? (
              <div className="pt-1">
                <PaletteButton variant="secondary" onClick={onOpenSignatures}>
                  <Plus className="size-3.5" />
                  Manage signatures
                </PaletteButton>
              </div>
            ) : null}
          </>
        )}
      </PaletteSection>

      <PaletteSection label="Composing">
        <PaletteNavRow
          label="Templates"
          description="Saved replies to insert while you write"
          value={templateCountLabel}
          onClick={onOpenTemplates}
        />
        <PaletteSettingRow
          label="Undo send"
          description="How long a sent message waits before leaving"
        >
          <PaletteSegmentedControl
            label="Undo send"
            value={String(settings.undoSendSeconds)}
            options={UNDO_SEND_SEGMENTS}
            onValueChange={(value) => {
              const option = UNDO_SEND_SECONDS_OPTIONS.find(
                (entry) => String(entry.value) === value,
              );
              if (option) updateSettings({ undoSendSeconds: option.value });
            }}
          />
        </PaletteSettingRow>
        <PaletteSettingRow
          label="Signature position"
          description="Where your signature appears in replies and forwards"
        >
          <PaletteSelect
            id="mail-writing-signature-position"
            label="Signature position"
            compact
            value={settings.replySignaturePosition}
            options={SIGNATURE_POSITION_OPTIONS}
            onValueChange={(replySignaturePosition) =>
              updateSettings({ replySignaturePosition })
            }
          />
        </PaletteSettingRow>
        <SettingToggleRow
          label="Signature separator"
          description='Insert "--" before the signature block'
          checked={settings.signatureSeparatorEnabled}
          onToggle={() =>
            updateSettings({
              signatureSeparatorEnabled: !settings.signatureSeparatorEnabled,
            })
          }
        />
        <SettingToggleRow
          label="Plain text only"
          description="New messages start without rich formatting"
          checked={settings.plainTextMode}
          onToggle={() =>
            updateSettings({ plainTextMode: !settings.plainTextMode })
          }
        />
        <SettingToggleRow
          label="Auto-select reply identity"
          description="Reply from the address the message was sent to, plus addresses included"
          checked={settings.autoSelectReplyIdentity}
          onToggle={() =>
            updateSettings({
              autoSelectReplyIdentity: !settings.autoSelectReplyIdentity,
            })
          }
        />
        <SettingToggleRow
          label="Attachment reminder"
          description="Warn when you mention attachments but none are added"
          checked={settings.attachmentReminderEnabled}
          onToggle={() =>
            updateSettings({
              attachmentReminderEnabled: !settings.attachmentReminderEnabled,
            })
          }
        />
        {settings.attachmentReminderEnabled ? (
          <>
            <PaletteSettingRow
              label="Reminder keywords"
              description="Checked in subject and body before sending"
            >
              <PaletteButton
                variant="secondary"
                onClick={() => setShowKeywords((current) => !current)}
              >
                {showKeywords
                  ? "Done"
                  : `Edit (${settings.attachmentReminderKeywords.length})`}
              </PaletteButton>
            </PaletteSettingRow>
            {showKeywords ? (
              <div className="mb-2 rounded-[14px] bg-background/50 p-3.5 ring-1 ring-inset ring-border">
                <div className="flex flex-wrap gap-1.5">
                  {settings.attachmentReminderKeywords.map((keyword) => (
                    <span
                      key={keyword}
                      className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[12.5px] font-medium text-foreground ring-1 ring-inset ring-border"
                    >
                      {keyword}
                      <button
                        type="button"
                        aria-label={`Remove ${keyword}`}
                        onClick={() =>
                          updateSettings({
                            attachmentReminderKeywords:
                              settings.attachmentReminderKeywords.filter(
                                (entry) => entry !== keyword,
                              ),
                          })
                        }
                        className="cursor-pointer rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <form
                  className="mt-3 flex gap-2"
                  action={() => {
                    const trimmed = newKeyword.trim().toLowerCase();
                    if (
                      trimmed &&
                      !settings.attachmentReminderKeywords.includes(trimmed)
                    ) {
                      updateSettings({
                        attachmentReminderKeywords: [
                          ...settings.attachmentReminderKeywords,
                          trimmed,
                        ],
                      });
                    }
                    setNewKeyword("");
                  }}
                >
                  <input
                    id="mail-writing-reminder-keyword"
                    aria-label="Reminder keywords"
                    value={newKeyword}
                    onChange={(event) => setNewKeyword(event.target.value)}
                    placeholder="Add keyword…"
                    className={PALETTE_INPUT_CLASS}
                  />
                  <PaletteButton
                    type="submit"
                    variant="primary"
                    className="h-11 shrink-0 md:h-9"
                  >
                    Add
                  </PaletteButton>
                </form>
              </div>
            ) : null}
          </>
        ) : null}
      </PaletteSection>

      <PaletteSection label="Sending">
        <SettingToggleRow
          label="Remove photo location"
          description="Strips camera and place data from attached images"
          checked={settings.stripImageMetadata}
          onToggle={() =>
            updateSettings({ stripImageMetadata: !settings.stripImageMetadata })
          }
        />
        <SettingToggleRow
          label="Sign outgoing mail"
          description="Lets people outside Solace confirm it came from you"
          checked={settings.signOutgoingMail}
          onToggle={() =>
            updateSettings({ signOutgoingMail: !settings.signOutgoingMail })
          }
        />
      </PaletteSection>
    </PaletteView>
  );
}
