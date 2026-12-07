"use client";

import { useId, useRef, useState, type ChangeEvent } from "react";
import {
  getErrorMessage,
  partitionCalendarsByKind,
} from "@workspace/calendar-core";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import {
  AlertCircle,
  Check,
  ChevronRight,
  FileText,
  Loader2,
  Upload,
} from "lucide-react";

import { useImportIcs } from "@/hooks/use-import-ics";
import type { Calendar } from "@/lib/types/calendar";
import { PaletteSection, PaletteView } from "./command-palette/palette-ui";
import { PALETTE_ROW_CLASS } from "./command-palette/palette-styles";

type PickedIcsFile = { name: string; content: string };

interface IcsImportPanelProps {
  calendars: Calendar[];
  onBack: () => void;
}

function isIcsFileName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(".ics");
}

export function IcsImportPanel({ calendars, onBack }: IcsImportPanelProps) {
  const importIcs = useImportIcs();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const calendarRadioName = useId();
  const [pickedFile, setPickedFile] = useState<PickedIcsFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [importCalendarId, setImportCalendarId] = useState<string>();

  const { ownedCalendars } = partitionCalendarsByKind(calendars);
  const selectedCalendarId =
    importCalendarId ??
    (ownedCalendars.find((calendar) => calendar.isDefault) ?? ownedCalendars[0])
      ?.id;
  const hasOwnedCalendars = ownedCalendars.length > 0;

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!isIcsFileName(file.name)) {
      setFileError("Choose a .ics calendar file to import");
      return;
    }
    try {
      setPickedFile({ name: file.name, content: await file.text() });
      setFileError(null);
      importIcs.reset();
    } catch (error) {
      setFileError(
        getErrorMessage(error, "Unable to read that file. Choose it again."),
      );
    }
  };

  const handleImport = () => {
    if (!pickedFile || !selectedCalendarId) return;
    importIcs.mutate(
      {
        calendarId: selectedCalendarId,
        icsContent: pickedFile.content,
        fileName: pickedFile.name,
      },
      { onSuccess: () => setPickedFile(null) },
    );
  };

  const errorMessage =
    fileError ??
    (importIcs.error
      ? getErrorMessage(
          importIcs.error,
          "Events not imported. Check the file and try again.",
        )
      : null);

  return (
    <PaletteView
      title="Import .ics File"
      onBack={onBack}
      footer={
        pickedFile && hasOwnedCalendars ? (
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              onClick={handleImport}
              disabled={importIcs.isPending || !selectedCalendarId}
              className="h-8"
            >
              {importIcs.isPending ? (
                <>
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                  Importing…
                </>
              ) : (
                <>
                  <Upload className="mr-1.5 size-3.5" />
                  Import events
                </>
              )}
            </Button>
          </div>
        ) : undefined
      }
    >
      <PaletteSection label="File">
        <input
          ref={fileInputRef}
          type="file"
          accept=".ics,text/calendar"
          className="hidden"
          aria-label="Choose .ics file"
          onChange={(event) => void handleFileChange(event)}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={!hasOwnedCalendars || importIcs.isPending}
          className={PALETTE_ROW_CLASS}
        >
          <FileText className="size-4 text-muted-foreground shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-[15px] leading-[130%] truncate">
              {pickedFile ? pickedFile.name : "Choose file"}
            </div>
            {pickedFile ? (
              <div className="text-[13px] leading-[130%] text-muted-foreground">
                Click to choose another file
              </div>
            ) : null}
          </div>
          <ChevronRight className="size-4 text-muted-foreground/50 shrink-0" />
        </button>
        <p className="px-2 pb-2 text-[13px] leading-[130%] text-muted-foreground">
          {hasOwnedCalendars
            ? "Events are copied once into the calendar you choose."
            : "Create a calendar before importing events from a file."}
        </p>

        {errorMessage ? (
          <p
            role="alert"
            className="mx-2 mb-2 flex items-center gap-1 text-[13px] text-destructive"
          >
            <AlertCircle className="size-3 shrink-0" />
            {errorMessage}
          </p>
        ) : null}

        {pickedFile && hasOwnedCalendars ? (
          <fieldset className="mt-1 min-w-0">
            <legend className="w-full px-2 pt-2 pb-1 text-[13px] font-medium text-muted-foreground">
              Import into
            </legend>
            <div className="flex flex-col gap-1">
              {ownedCalendars.map((calendar) => {
                const selected = calendar.id === selectedCalendarId;
                return (
                  <label
                    key={calendar.id}
                    className={`${PALETTE_ROW_CLASS} has-focus-visible:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring`}
                  >
                    <input
                      type="radio"
                      name={calendarRadioName}
                      value={calendar.id}
                      checked={selected}
                      onChange={() => setImportCalendarId(calendar.id)}
                      className="sr-only"
                    />
                    <span className="flex size-5 shrink-0 items-center justify-center">
                      <span
                        className="size-3 rounded-full"
                        style={{
                          backgroundColor: getColorSwatchValue(calendar.color),
                        }}
                      />
                    </span>
                    <span className="text-[15px] leading-[130%] flex-1 truncate">
                      {calendar.name}
                    </span>
                    {calendar.isDefault ? (
                      <span className="text-[13px] text-muted-foreground shrink-0">
                        Default
                      </span>
                    ) : null}
                    {selected ? (
                      <Check className="size-3.5 text-accent shrink-0" />
                    ) : null}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : null}
      </PaletteSection>
    </PaletteView>
  );
}
