"use client";

import { MAIL_AUTO_ADVANCE_OPTIONS } from "@workspace/calendar-core";
import { useMailDisplaySettings } from "@/lib/mail/mail-display-settings";
import { useMailListSettings } from "@/lib/mail/mail-list-settings";
import { getMailShortcutHelpItems } from "@/hooks/use-mail-keyboard-shortcuts";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import {
  PaletteNavRow,
  PaletteSection,
  PaletteSectionLabel,
  PaletteSegmentedControl,
  PaletteSelect,
  PaletteSettingRow,
  PaletteView,
} from "@/components/command-palette/palette-ui";

const REMOTE_IMAGES_SEGMENTS = [
  { value: "ask", label: "Ask" },
  { value: "block", label: "Block" },
  { value: "allow", label: "Always load" },
] as const;

const EMAIL_APPEARANCE_SEGMENTS = [
  { value: "auto", label: "Automatic" },
  { value: "dark", label: "Dark" },
  { value: "original", label: "Original" },
] as const;

const DENSITY_SEGMENTS = [
  { value: "compact", label: "Compact" },
  { value: "comfortable", label: "Comfortable" },
] as const;

const MARK_AS_READ_OPTIONS = [
  { value: "instant", label: "Instantly" },
  { value: "delayed", label: "After 3 seconds" },
  { value: "never", label: "Never (manual)" },
] as const;

const UNDO_DURATION_OPTIONS = [
  { value: "3000", label: "3 seconds" },
  { value: "5000", label: "5 seconds" },
  { value: "10000", label: "10 seconds" },
  { value: "15000", label: "15 seconds" },
] as const;

export function MailReadingSettings({
  goBack,
  onOpenTrustedSenders,
}: {
  goBack: () => void;
  onOpenTrustedSenders: () => void;
}) {
  const { settings: display, updateSettings: updateDisplay } =
    useMailDisplaySettings();
  const { settings: list, updateSettings: updateList } = useMailListSettings();
  const shortcuts = getMailShortcutHelpItems();

  const trustedCount = display.trustedSenders.length;
  const trustedValue =
    trustedCount === 0
      ? "None"
      : trustedCount === 1
        ? "1 sender"
        : `${trustedCount} senders`;

  return (
    <PaletteView
      title="Reading"
      subtitle="How messages look, load, and behave in your inbox."
      onBack={goBack}
      showPrivacyFooter
    >
      <PaletteSection label="Content and privacy">
        <PaletteSettingRow
          label="Remote images"
          description="Trackers stay blocked even when images load"
        >
          <PaletteSegmentedControl
            label="Remote images"
            value={display.externalContentPolicy}
            options={REMOTE_IMAGES_SEGMENTS}
            onValueChange={(externalContentPolicy) =>
              updateDisplay({ externalContentPolicy })
            }
          />
        </PaletteSettingRow>
        <PaletteNavRow
          label="Trusted senders"
          description="Always load remote images from these addresses"
          value={trustedValue}
          onClick={onOpenTrustedSenders}
        />
        <PaletteSettingRow
          label="Email appearance"
          description="Automatic darkens plain mail and keeps newsletters as designed"
        >
          <PaletteSegmentedControl
            label="Email appearance"
            value={display.emailAppearance}
            options={EMAIL_APPEARANCE_SEGMENTS}
            onValueChange={(emailAppearance) =>
              updateDisplay({ emailAppearance })
            }
          />
        </PaletteSettingRow>
        <SettingToggleRow
          label="Block tracking pixels"
          description="Blocks known trackers and tiny tracking images"
          checked={display.blockTrackingPixels}
          onToggle={() =>
            updateDisplay({ blockTrackingPixels: !display.blockTrackingPixels })
          }
        />
        <SettingToggleRow
          label="Confirm links before opening"
          description="Shows where a link goes. Suspicious links always ask."
          checked={display.confirmExternalLinks}
          onToggle={() =>
            updateDisplay({
              confirmExternalLinks: !display.confirmExternalLinks,
            })
          }
        />
        <SettingToggleRow
          label="List inline images as attachments"
          description="Show embedded images in the attachment chips above the body"
          checked={!display.hideInlineImageAttachments}
          onToggle={() =>
            updateDisplay({
              hideInlineImageAttachments: !display.hideInlineImageAttachments,
            })
          }
        />
        <SettingToggleRow
          label="Attachment image previews"
          description="Show hover previews for image and PDF attachments"
          checked={display.attachmentImagePreviewsEnabled}
          onToggle={() =>
            updateDisplay({
              attachmentImagePreviewsEnabled:
                !display.attachmentImagePreviewsEnabled,
            })
          }
        />
      </PaletteSection>

      <PaletteSection label="Message list">
        <PaletteSettingRow
          label="Row density"
          description="How much space each message row takes"
        >
          <PaletteSegmentedControl
            label="Row density"
            value={list.density}
            options={DENSITY_SEGMENTS}
            onValueChange={(density) => updateList({ density })}
          />
        </PaletteSettingRow>
        <SettingToggleRow
          label="Show label chips in list"
          description="Display colored label tags on each message row"
          checked={list.showLabelChipsInList}
          onToggle={() =>
            updateList({ showLabelChipsInList: !list.showLabelChipsInList })
          }
        />
        <SettingToggleRow
          label="Thread expand in list"
          description="Allow expanding threads inline to see all messages"
          checked={list.threadExpandInList}
          onToggle={() =>
            updateList({ threadExpandInList: !list.threadExpandInList })
          }
        />
        <PaletteSettingRow
          label="Mark as read delay"
          description="How long before an opened message is marked as read"
        >
          <PaletteSelect
            id="mail-reading-mark-read"
            label="Mark as read delay"
            compact
            value={list.markAsReadDelay}
            options={MARK_AS_READ_OPTIONS}
            onValueChange={(markAsReadDelay) =>
              updateList({ markAsReadDelay })
            }
          />
        </PaletteSettingRow>
        <PaletteSettingRow
          label="After archiving or deleting"
          description="What opens next after the current message leaves the list"
        >
          <PaletteSelect
            id="mail-reading-auto-advance"
            label="After archiving or deleting"
            compact
            value={list.autoAdvance}
            options={MAIL_AUTO_ADVANCE_OPTIONS}
            onValueChange={(autoAdvance) => updateList({ autoAdvance })}
          />
        </PaletteSettingRow>
        <PaletteSettingRow
          label="Undo toast duration"
          description="How long the undo button stays after deleting or archiving"
        >
          <PaletteSelect
            id="mail-reading-undo-toast"
            label="Undo toast duration"
            compact
            value={String(list.undoToastDurationMs)}
            options={UNDO_DURATION_OPTIONS}
            onValueChange={(value) =>
              updateList({ undoToastDurationMs: Number(value) })
            }
          />
        </PaletteSettingRow>
      </PaletteSection>

      <PaletteSection label="Keyboard">
        <SettingToggleRow
          label="Keyboard shortcuts"
          description="Enable j/k, r, e, s, and other mail shortcuts"
          checked={list.keyboardShortcutsEnabled}
          onToggle={() =>
            updateList({
              keyboardShortcutsEnabled: !list.keyboardShortcutsEnabled,
            })
          }
        />
        {list.keyboardShortcutsEnabled ? (
          <div className="mt-3">
            <PaletteSectionLabel>Available shortcuts</PaletteSectionLabel>
            <div className="mt-1.5 flex flex-col gap-2">
              {shortcuts.map(({ key, label }) => (
                <div
                  key={key}
                  className="flex items-center justify-between text-[13px]"
                >
                  <span className="text-muted-foreground">{label}</span>
                  <kbd className="rounded-[6px] bg-muted px-2 py-0.5 font-mono text-[11.5px] font-medium text-foreground ring-1 ring-inset ring-border">
                    {key === " " ? "Space" : key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </PaletteSection>
    </PaletteView>
  );
}
