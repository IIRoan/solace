import type { Dispatch } from "react";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import { Download, Save, Star, Trash2 } from "lucide-react";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { useCalendarIcsExport } from "@/hooks/use-calendar-ics-export";
import {
  handleCalendarCreate,
  handleCalendarDelete,
  handleCalendarUpdate,
} from "@/components/command-palette/calendar-utils";
import { PRESET_COLORS } from "@/components/command-palette/navigation-config";
import { SettingToggleRow } from "@/components/command-palette/setting-toggle-row";
import {
  calendarFormSetters,
  type CalendarFormAction,
  type CalendarFormState,
} from "./calendar-form-state";
import { PALETTE_INPUT_CLASS } from "@/components/command-palette/palette-styles";
import {
  PaletteButton,
  PaletteField,
  PaletteView,
} from "@/components/command-palette/palette-ui";
import { confirmActionToast } from "@/components/settings/settings-confirm-toast";

const EDITOR_COPY = {
  create: { title: "Create Calendar", submit: "Create", busy: "Creating…" },
  edit: { title: "Edit Calendar", submit: "Save", busy: "Saving…" },
};

type CalendarEditorProps = {
  mode: keyof typeof EDITOR_COPY;
  form: CalendarFormState;
  dispatch: Dispatch<CalendarFormAction>;
  onBack: () => void;
};

function CalendarFormFields({
  form,
  dispatch,
}: Pick<CalendarEditorProps, "form" | "dispatch">) {
  return (
    <div className="mt-4">
      <PaletteField label="Name" htmlFor="calendar-name">
        <input
          id="calendar-name"
          value={form.name}
          onChange={(e) =>
            dispatch({ type: "changeName", name: e.target.value })
          }
          placeholder="Calendar name"
          aria-invalid={form.errors.name ? true : undefined}
          className={`${PALETTE_INPUT_CLASS} ${form.errors.name ? "ring-destructive" : ""}`}
        />
        {form.errors.name && (
          <p role="alert" className="text-[13px] text-destructive">
            {form.errors.name}
          </p>
        )}
      </PaletteField>

      <PaletteField label="Color">
        <fieldset
          aria-label="Color"
          className="flex min-w-0 flex-wrap gap-1.5 pt-0.5"
        >
          {PRESET_COLORS.map((preset) => (
            <SimpleTooltip content={preset.label} key={preset.value}>
              <button
                type="button"
                aria-pressed={form.color === preset.value}
                onClick={() =>
                  dispatch({ type: "changeColor", color: preset.value })
                }
                className={`tap-target flex size-8 cursor-pointer items-center justify-center rounded-full outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring ${
                  form.color === preset.value
                    ? "ring-2 ring-foreground/75"
                    : "hover:ring-2 hover:ring-foreground/30"
                }`}
                aria-label={preset.label}
              >
                <span
                  aria-hidden
                  className="size-5 rounded-full"
                  style={{
                    backgroundColor: getColorSwatchValue(preset.value),
                  }}
                />
              </button>
            </SimpleTooltip>
          ))}
        </fieldset>
        {form.errors.color && (
          <p role="alert" className="text-[13px] text-destructive">
            {form.errors.color}
          </p>
        )}
      </PaletteField>

      <div className="mt-2">
        <SettingToggleRow
          checked={form.isDefault}
          description="Use this calendar by default for new events."
          icon={Star}
          label="Default calendar"
          onToggle={() => dispatch({ type: "toggleDefault" })}
        />
      </div>
    </div>
  );
}

export function CalendarEditorView({
  mode,
  form,
  dispatch,
  onBack,
}: CalendarEditorProps) {
  const calendarData = useSharedCalendarData();
  const { calendars } = calendarData;
  const setters = calendarFormSetters(dispatch);
  const copy = EDITOR_COPY[mode];
  const icsExport = useCalendarIcsExport();
  const { name, color, isDefault, saving, editingCalendar } = form;
  const editedCalendar = mode === "edit" ? editingCalendar : null;

  const submit = () =>
    mode === "create"
      ? handleCalendarCreate(
          name,
          color,
          isDefault,
          calendars,
          calendarData,
          setters,
          onBack,
        )
      : handleCalendarUpdate(
          name,
          color,
          isDefault,
          calendars,
          editingCalendar,
          calendarData,
          setters,
          onBack,
        );

  return (
    <PaletteView
      title={copy.title}
      backLabel="Calendars and feeds"
      onBack={onBack}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {editedCalendar && (
              <PaletteButton
                variant="destructive"
                onClick={() =>
                  confirmActionToast({
                    id: `confirm-delete-calendar-${editedCalendar.id}`,
                    title: `Delete “${editedCalendar.name}”?`,
                    description:
                      "All events in this calendar will be permanently deleted.",
                    confirmLabel: "Delete calendar",
                    destructive: true,
                    onConfirm: () =>
                      handleCalendarDelete(
                        editedCalendar,
                        calendarData,
                        setters.setCalendarSaving,
                        onBack,
                      ),
                  })
                }
                disabled={saving}
              >
                <Trash2 className="size-3.5" />
                Delete
              </PaletteButton>
            )}
            {editedCalendar && (
              <PaletteButton
                variant="secondary"
                loading={icsExport.isPending}
                onClick={() => icsExport.mutate([editedCalendar])}
                disabled={saving || icsExport.isPending}
              >
                {icsExport.isPending ? null : <Download className="size-3.5" />}
                Export as .ics
              </PaletteButton>
            )}
          </div>
          <div className="ml-auto">
            <PaletteButton
              variant="primary"
              loading={saving}
              onClick={submit}
              disabled={saving}
            >
              {saving ? null : <Save className="size-3.5" />}
              {saving ? copy.busy : copy.submit}
            </PaletteButton>
          </div>
        </div>
      }
    >
      <CalendarFormFields form={form} dispatch={dispatch} />
    </PaletteView>
  );
}
