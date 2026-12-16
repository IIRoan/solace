import React from "react";
import { MailSheetList } from "./MailSheetList";
import { useMailPalette } from "@workspace/native-core/components/mail/mail-ui";
import { SheetRow } from "@workspace/native-core/components/sheet";

interface MailBulkMoreSheetProps {
  showArchive: boolean;
  showStar: boolean;
  showUnstar: boolean;
  showMove: boolean;
  showDeleteForever: boolean;
  onArchive: () => void;
  onStar: () => void;
  onUnstar: () => void;
  onLabels: () => void;
  onMove: () => void;
  onDeleteForever: () => void;
}

export function MailBulkMoreSheet({
  showArchive,
  showStar,
  showUnstar,
  showMove,
  showDeleteForever,
  onStar,
  onUnstar,
  onLabels,
  onMove,
  onDeleteForever,
  onArchive,
}: MailBulkMoreSheetProps) {
  const palette = useMailPalette();

  return (
    <MailSheetList>
      {showArchive ? (
        <SheetRow variant="mail" icon="archive" label="Archive" onPress={onArchive} />
      ) : null}
      {showStar ? (
        <SheetRow
          variant="mail"
          icon="star"
          label="Star"
          onPress={onStar}
          showDivider={showArchive}
        />
      ) : null}
      {showUnstar ? (
        <SheetRow
          variant="mail"
          icon="star"
          label="Unstar"
          iconColor={palette.star}
          onPress={onUnstar}
          showDivider={showArchive || showStar}
        />
      ) : null}
      <SheetRow
        variant="mail"
        icon="tag"
        label="Labels"
        accessory="chevron-right"
        onPress={onLabels}
        showDivider={showArchive || showStar || showUnstar}
      />
      {showMove ? (
        <SheetRow
          variant="mail"
          icon="folder"
          label="Move to…"
          accessory="chevron-right"
          onPress={onMove}
          showDivider
        />
      ) : null}
      {showDeleteForever ? (
        <SheetRow
          variant="mail"
          icon="trash-2"
          label="Delete forever"
          destructive
          onPress={onDeleteForever}
          showDivider
        />
      ) : null}
    </MailSheetList>
  );
}
