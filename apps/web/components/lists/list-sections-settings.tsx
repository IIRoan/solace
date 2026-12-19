"use client";

import { useId, useState, type ReactNode } from "react";
import { Pipette, Plus, Trash2 } from "lucide-react";
import {
  LIST_SECTIONS_MAX,
  LIST_SECTION_ICONS,
  LIST_SECTION_ICON_LABELS,
  LIST_SECTION_LABEL_MAX,
  PRESET_COLOR_OPTIONS,
  addListSection,
  changeListSection,
  isHexColor,
  isListKind,
  listSectionIcon,
  listSectionRemovedMessage,
  newListSection,
  parseListSectionHex,
  removeListSection,
  unusedListSectionColor,
  type ListSection,
  type ListSectionIcon,
} from "@workspace/calendar-core";
import type { ListSectionsChange } from "@workspace/calendar-client/use-lists";
import { getColorSwatchValue, getEventColorStyles } from "@workspace/ui/components/calendar";
import { Button } from "@workspace/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@workspace/ui/components/ui/popover";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";

import { PaletteButton } from "@/components/command-palette/palette-ui";
import { PALETTE_INPUT_CLASS } from "@/components/command-palette/palette-styles";
import { SectionGlyph } from "./section-glyph";

const FIELD_CLASS = PALETTE_INPUT_CLASS;
const PILL_CLASS =
  "flex h-9 cursor-pointer items-center gap-2 rounded-full pr-4 pl-3 text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11";
const RING_CLASS = "ring-[color-mix(in_oklab,var(--event-color)_55%,var(--foreground))]";
const EDITOR_CLASS = "w-[min(316px,calc(100dvw-2rem))] rounded-[16px] p-3";

/** Name, icon and colour of one section: twelve swatches, then any colour typed as hex. */
function SectionEditor({
  name,
  color,
  icon,
  onName,
  onNameDone,
  onEnter,
  onColor,
  onIcon,
  children,
}: {
  name: string;
  color: string;
  icon: ListSectionIcon;
  onName: (name: string) => void;
  onNameDone: () => void;
  onEnter?: () => void;
  onColor: (color: string) => void;
  onIcon: (icon: ListSectionIcon) => void;
  children: ReactNode;
}) {
  const hexId = useId();
  const custom = isHexColor(color);
  const [hex, setHex] = useState(custom ? color.slice(1) : "");
  const [hexError, setHexError] = useState(false);
  const typed = parseListSectionHex(hex);
  const commitHex = () => {
    setHexError(hex.trim() !== "" && typed === null);
    if (typed && typed !== color) onColor(typed);
  };
  return (
    <div className="flex flex-col gap-3" style={getEventColorStyles(color)}>
      <div className="flex items-center gap-2">
        <span aria-hidden className="event-chip flex size-10 shrink-0 items-center justify-center rounded-[11px] max-md:size-11">
          <SectionGlyph icon={icon} className="size-5" />
        </span>
        <input
          value={name}
          onChange={(event) => onName(event.target.value)}
          onBlur={onNameDone}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            if (onEnter) onEnter();
            else event.currentTarget.blur();
          }}
          aria-label="Section name"
          placeholder="Section name"
          maxLength={LIST_SECTION_LABEL_MAX}
          autoComplete="off"
          className={FIELD_CLASS}
        />
      </div>
      <div role="radiogroup" aria-label="Section icon" className="grid grid-cols-8 gap-1">
        {LIST_SECTION_ICONS.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={option === icon}
            aria-label={LIST_SECTION_ICON_LABELS[option]}
            onClick={() => onIcon(option)}
            className={cn(
              "flex aspect-square cursor-pointer items-center justify-center rounded-[10px] text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              option === icon && cn("event-chip ring-1 hover:bg-transparent", RING_CLASS),
            )}
          >
            <SectionGlyph icon={option} aria-hidden className="size-[18px]" />
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Section color" className="grid grid-cols-7 gap-1">
        {PRESET_COLOR_OPTIONS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            role="radio"
            aria-checked={color === preset.value}
            aria-label={preset.label}
            onClick={() => {
              setHex("");
              setHexError(false);
              onColor(preset.value);
            }}
            className={cn(
              "flex aspect-square cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
              color === preset.value && "ring-2 ring-foreground/70",
            )}
          >
            <span aria-hidden className="size-6 rounded-full" style={{ backgroundColor: getColorSwatchValue(preset.value) }} />
          </button>
        ))}
        <label
          htmlFor={hexId}
          aria-hidden
          className={cn(
            "flex aspect-square cursor-pointer items-center justify-center rounded-full text-foreground",
            custom && "ring-2 ring-foreground/70",
          )}
        >
          <span
            className="flex size-6 items-center justify-center rounded-full border border-input-border"
            style={custom ? { backgroundColor: color } : undefined}
          >
            {custom ? null : <Pipette className="size-3.5" />}
          </span>
        </label>
      </div>
      <div className="flex items-center gap-2">
        <div data-field className="flex h-9 w-[148px] shrink-0 items-center gap-2 rounded-[10px] border border-input-border px-2.5 max-md:h-11">
          <span
            aria-hidden
            className="size-4 shrink-0 rounded-full border border-input-border"
            style={{ backgroundColor: typed ?? (custom ? color : undefined) }}
          />
          <span aria-hidden className="text-[14px] text-muted-foreground">
            #
          </span>
          <input
            id={hexId}
            value={hex}
            onChange={(event) => {
              setHex(event.target.value);
              setHexError(false);
            }}
            onBlur={commitHex}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitHex();
            }}
            aria-label="Custom color, as hex"
            aria-invalid={hexError ? true : undefined}
            aria-describedby={hexError ? `${hexId}-error` : undefined}
            placeholder="5E8C6A"
            maxLength={7}
            spellCheck={false}
            autoComplete="off"
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-[14px] text-foreground uppercase tabular-nums placeholder:text-muted-foreground max-md:text-base"
          />
        </div>
        {children}
      </div>
      {hexError ? (
        <p id={`${hexId}-error`} className="-mt-1.5 text-[13px] text-destructive">
          Use 6 hex digits, like 5E8C6A.
        </p>
      ) : null}
    </div>
  );
}

function SectionEdit({
  section,
  sections,
  index,
  count,
  save,
  onRemoved,
}: {
  section: ListSection;
  sections: readonly ListSection[];
  index: number;
  count: number;
  save: (change: ListSectionsChange) => void;
  onRemoved: () => void;
}) {
  const [name, setName] = useState(section.label);
  const change = (next: Partial<Pick<ListSection, "label" | "color" | "icon">>) =>
    save((current) => changeListSection(current, section.id, next));
  const remove = () => {
    save((current) => removeListSection(current, section.id));
    onRemoved();
    toast.success(listSectionRemovedMessage(sections, section, count), {
      action: { label: "Undo", onClick: () => save((current) => addListSection(current, section, index)) },
    });
  };
  return (
    <SectionEditor
      name={name}
      color={section.color}
      icon={listSectionIcon(section)}
      onName={setName}
      onNameDone={() => {
        const label = name.trim();
        if (!label) setName(section.label);
        else if (label !== section.label) change({ label });
      }}
      onColor={(color) => change({ color })}
      onIcon={(icon) => change({ icon })}
    >
      {isListKind(section.id) ? null : (
        <PaletteButton type="button" variant="destructive" className="ml-auto" onClick={remove}>
          <Trash2 aria-hidden className="size-3.5" />
          Remove
        </PaletteButton>
      )}
    </SectionEditor>
  );
}

function NewSection({
  sections,
  save,
  onAdded,
}: {
  sections: readonly ListSection[];
  save: (change: ListSectionsChange) => void;
  onAdded: () => void;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(() => unusedListSectionColor(sections));
  const [icon, setIcon] = useState<ListSectionIcon>("star");
  const label = name.trim();
  const add = () => {
    if (!label) return;
    const section = newListSection(label, color, icon);
    save((current) => addListSection(current, section));
    onAdded();
  };
  return (
    <SectionEditor
      name={name}
      color={color}
      icon={icon}
      onName={setName}
      onNameDone={() => undefined}
      onEnter={add}
      onColor={setColor}
      onIcon={setIcon}
    >
      <Button type="button" size="sm" className="ml-auto" disabled={!label} onClick={add}>
        Add section
      </Button>
    </SectionEditor>
  );
}

/** The board's sections as pills in their own colour; each opens its name, icon and colour, and sections of the user's own can be added. */
export function ListSectionsSettings({
  sections,
  counts,
  shared,
  save,
}: {
  sections: readonly ListSection[];
  counts: Record<string, number>;
  shared: boolean;
  save: (change: ListSectionsChange) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const close = () => setOpen(null);
  const openChange = (id: string) => (next: boolean) => {
    // A field being typed in saves on blur, so closing blurs it first.
    if (!next && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setOpen(next ? id : null);
  };
  return (
    <section aria-labelledby="lists-sections" className="flex flex-col gap-3">
      <h3 id="lists-sections" className="text-[12.5px] font-semibold text-muted-foreground">
        Sections
      </h3>
      <ul className="flex flex-wrap gap-2">
        {sections.map((section, index) => (
          <li key={section.id} style={getEventColorStyles(section.color)}>
            <Popover open={open === section.id} onOpenChange={openChange(section.id)}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={cn(PILL_CLASS, "event-chip transition-opacity hover:opacity-90 data-[state=open]:ring-2 data-[state=open]:ring-offset-2 data-[state=open]:ring-offset-card", RING_CLASS)}
                >
                  <SectionGlyph icon={listSectionIcon(section)} aria-hidden className="size-4" />
                  {section.label}
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" aria-label={`${section.label} section`} className={EDITOR_CLASS}>
                <SectionEdit
                  section={section}
                  sections={sections}
                  index={index}
                  count={counts[section.id] ?? 0}
                  save={save}
                  onRemoved={close}
                />
              </PopoverContent>
            </Popover>
          </li>
        ))}
        {sections.length < LIST_SECTIONS_MAX ? (
          <li>
            <Popover open={open === "new"} onOpenChange={openChange("new")}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    PILL_CLASS,
                    "bg-muted text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-foreground/[0.08] hover:text-foreground data-[state=open]:bg-hover data-[state=open]:text-foreground dark:hover:bg-foreground/[0.12]",
                  )}
                >
                  <Plus aria-hidden className="size-4" />
                  Add
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" aria-label="New section" className={EDITOR_CLASS}>
                <NewSection sections={sections} save={save} onAdded={close} />
              </PopoverContent>
            </Popover>
          </li>
        ) : null}
      </ul>
      <p className="text-[13px] text-muted-foreground">
        Sections you add keep notes and links.{shared ? " You both see the same sections." : ""}
      </p>
    </section>
  );
}
