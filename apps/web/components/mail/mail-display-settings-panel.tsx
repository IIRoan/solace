"use client";

import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import { useMailDisplaySettings } from "@/lib/mail/mail-display-settings";
import {
  PaletteField,
  PaletteNavRow,
  PaletteSection,
  PaletteSelect,
  PaletteView,
} from "@/components/command-palette/palette-ui";

const REMOTE_IMAGES_OPTIONS = [
  { value: "ask", label: "Ask before loading" },
  { value: "block", label: "Always block" },
  { value: "allow", label: "Always allow" },
] as const;

const EMAIL_APPEARANCE_OPTIONS = [
  { value: "auto", label: "Automatic" },
  { value: "dark", label: "Always dark" },
  { value: "original", label: "Original (as sent)" },
] as const;

export function MailDisplaySettingsPanel({
  goBack,
  onOpenTrustedSenders,
}: {
  goBack: () => void;
  onOpenTrustedSenders: () => void;
}) {
  const { settings, updateSettings } = useMailDisplaySettings();

  const trustedCount = settings.trustedSenders.length;
  const trustedLabel =
    trustedCount === 0
      ? "No trusted senders"
      : trustedCount === 1
        ? "1 trusted sender"
        : `${trustedCount} trusted senders`;

  return (
    <PaletteView title="Content & display" onBack={goBack}>
      <PaletteSection label="External content">
        <PaletteField
          label="Remote images"
          htmlFor="mail-remote-images"
          hint="How to handle images and other remote content in email bodies"
        >
          <PaletteSelect
            id="mail-remote-images"
            label="Remote images"
            value={settings.externalContentPolicy}
            options={REMOTE_IMAGES_OPTIONS}
            onValueChange={(externalContentPolicy) =>
              updateSettings({ externalContentPolicy })
            }
          />
        </PaletteField>

        <PaletteNavRow
          label="Trusted senders"
          description={trustedLabel}
          onClick={onOpenTrustedSenders}
        />

        <PaletteField
          label="Email appearance"
          htmlFor="mail-email-appearance"
          hint="Automatic darkens plain mail and keeps newsletters as designed"
        >
          <PaletteSelect
            id="mail-email-appearance"
            label="Email appearance"
            value={settings.emailAppearance}
            options={EMAIL_APPEARANCE_OPTIONS}
            onValueChange={(emailAppearance) =>
              updateSettings({ emailAppearance })
            }
          />
        </PaletteField>
      </PaletteSection>

      <PaletteSection label="Privacy">
        <SettingToggleRow
          label="Block tracking pixels"
          description="Blocks known trackers and tiny tracking images."
          checked={settings.blockTrackingPixels}
          onToggle={() =>
            updateSettings({
              blockTrackingPixels: !settings.blockTrackingPixels,
            })
          }
        />

        <SettingToggleRow
          label="Confirm links before opening"
          description="Shows where a link goes. Suspicious links always ask."
          checked={settings.confirmExternalLinks}
          onToggle={() =>
            updateSettings({
              confirmExternalLinks: !settings.confirmExternalLinks,
            })
          }
        />
      </PaletteSection>

      <PaletteSection label="Attachments">
        <SettingToggleRow
          label="List inline images as attachments"
          description="Show CID inline images in the attachment chips above the body"
          checked={!settings.hideInlineImageAttachments}
          onToggle={() =>
            updateSettings({
              hideInlineImageAttachments: !settings.hideInlineImageAttachments,
            })
          }
        />

        <SettingToggleRow
          label="Attachment image previews"
          description="Show hover previews for image and PDF attachments"
          checked={settings.attachmentImagePreviewsEnabled}
          onToggle={() =>
            updateSettings({
              attachmentImagePreviewsEnabled:
                !settings.attachmentImagePreviewsEnabled,
            })
          }
        />
      </PaletteSection>
    </PaletteView>
  );
}
