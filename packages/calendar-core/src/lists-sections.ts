import { CALENDAR_COLORS, type CalendarColorName } from "./color-utils";
import { newClientEntityId } from "./content-encryption";
import { LIST_KINDS, LIST_KIND_COLORS, LIST_KIND_LABELS, isListKind, listSectionIdOf, listSectionIdSchema, type ListKind } from "./lists";
import * as z from "./zod";

export const LIST_SECTION_LABEL_MAX = 40;
export const LIST_SECTIONS_MAX = 24;

/** Icons a section can wear; web draws them with Lucide, native with the nearest Feather icon. */
export const LIST_SECTION_ICONS = [
  "heart",
  "tv",
  "gamepad",
  "chef-hat",
  "film",
  "music",
  "book",
  "headphones",
  "map-pin",
  "compass",
  "mountain",
  "plane",
  "sun",
  "umbrella",
  "camera",
  "globe",
  "gift",
  "star",
  "smile",
  "users",
  "home",
  "shopping-bag",
  "zap",
  "award",
] as const;

export type ListSectionIcon = (typeof LIST_SECTION_ICONS)[number];

export const LIST_SECTION_ICON_LABELS: Record<ListSectionIcon, string> = {
  heart: "Heart",
  tv: "TV",
  gamepad: "Game controller",
  "chef-hat": "Chef’s hat",
  film: "Film",
  music: "Music",
  book: "Book",
  headphones: "Headphones",
  "map-pin": "Map pin",
  compass: "Compass",
  mountain: "Mountain",
  plane: "Plane",
  sun: "Sun",
  umbrella: "Umbrella",
  camera: "Camera",
  globe: "Globe",
  gift: "Gift",
  star: "Star",
  smile: "Smile",
  users: "People",
  home: "Home",
  "shopping-bag": "Shopping bag",
  zap: "Lightning",
  award: "Award",
};

const LIST_KIND_ICONS: Record<ListKind, ListSectionIcon> = { date: "heart", watch: "tv", play: "gamepad", cook: "chef-hat" };

const HEX_SECTION_COLOR = /^#[0-9A-F]{6}$/;

export const listSectionSchema = z.strictObject({
  id: listSectionIdSchema,
  label: z.string().trim().min(1).max(LIST_SECTION_LABEL_MAX),
  color: z.union([z.enum(CALENDAR_COLORS), z.string().regex(HEX_SECTION_COLOR)]),
  icon: z.enum(LIST_SECTION_ICONS).optional(),
});

export type ListSection = z.infer<typeof listSectionSchema>;

export const listSectionsSchema = z.array(listSectionSchema).max(LIST_SECTIONS_MAX);

/** Dates, Watch, Play and Cook as they come; renamed or recoloured, they still behave as their kind. */
export const DEFAULT_LIST_SECTIONS: readonly ListSection[] = LIST_KINDS.map((kind) => ({
  id: kind,
  label: LIST_KIND_LABELS[kind],
  color: LIST_KIND_COLORS[kind],
}));

const DATES: ListSection = { id: "date", label: LIST_KIND_LABELS.date, color: LIST_KIND_COLORS.date };

/** Saved sections in their order, then any built-in one they lack; a repeated id keeps its first. */
export function resolveListSections(saved: readonly ListSection[] | null | undefined): ListSection[] {
  const seen = new Set<string>();
  return [...(saved ?? []), ...DEFAULT_LIST_SECTIONS].filter((section) => {
    if (seen.has(section.id)) return false;
    seen.add(section.id);
    return true;
  });
}

/** The section an idea of `kind` shows in: its own, or Dates once its section was removed. */
export function listSectionOf(sections: readonly ListSection[], kind: string): ListSection {
  const id = listSectionIdOf(sections, kind);
  return sections.find((section) => section.id === id) ?? DATES;
}

/** `first`'s sections, then those of `second` it lacks, so sharing or leaving a list never loses one. */
export function mergeListSections(first: readonly ListSection[], second: readonly ListSection[]): ListSection[] {
  return resolveListSections([...first, ...second]).slice(0, LIST_SECTIONS_MAX);
}

export function newListSection(label: string, color: string, icon: ListSectionIcon): ListSection {
  return { id: newClientEntityId(), label: label.trim(), color, icon };
}

/** A section's own icon, else its kind's, else a star for one saved before it had an icon. */
export function listSectionIcon(section: ListSection): ListSectionIcon {
  return section.icon ?? (isListKind(section.id) ? LIST_KIND_ICONS[section.id] : "star");
}

/** `#RRGGBB` from what was typed, with or without its `#`; null when it is not six hex digits. */
export function parseListSectionHex(text: string): string | null {
  const hex = `#${text.trim().replace(/^#/, "").toUpperCase()}`;
  return HEX_SECTION_COLOR.test(hex) ? hex : null;
}

/** Section changes are idempotent, so one made again over the other member's newer sections lands once; `at` puts it back where it was. */
export function addListSection(sections: readonly ListSection[], section: ListSection, at = sections.length): ListSection[] {
  if (sections.some((known) => known.id === section.id)) return [...sections];
  return [...sections.slice(0, at), section, ...sections.slice(at)];
}

export function changeListSection(
  sections: readonly ListSection[],
  id: string,
  change: Partial<Pick<ListSection, "label" | "color" | "icon">>,
): ListSection[] {
  return sections.map((section) => (section.id === id ? { ...section, ...change } : section));
}

/** Built-in sections stay; a removed one's ideas show in Dates. */
export function removeListSection(sections: readonly ListSection[], id: string): ListSection[] {
  return sections.filter((section) => section.id !== id || LIST_KINDS.some((kind) => kind === id));
}

/** The toast after removing a section: its ideas now show in Dates, under whatever name Dates has. */
export function listSectionRemovedMessage(sections: readonly ListSection[], removed: ListSection, ideas: number): string {
  const dates = listSectionOf(sections, "date").label;
  if (ideas === 0) return `${removed.label} removed.`;
  return `${removed.label} removed. ${ideas === 1 ? "Its idea moved" : `Its ${ideas} ideas moved`} to ${dates}.`;
}

/** A colour no section uses yet, else the first. */
export function unusedListSectionColor(sections: readonly ListSection[]): CalendarColorName {
  return CALENDAR_COLORS.find((color) => sections.every((section) => section.color !== color)) ?? CALENDAR_COLORS[0];
}
