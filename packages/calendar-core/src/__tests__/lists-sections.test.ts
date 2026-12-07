import { describe, expect, it } from "@jest/globals";
import {
  DEFAULT_LIST_SECTIONS,
  LIST_SECTIONS_MAX,
  addListSection,
  changeListSection,
  countListIdeasBySection,
  groupListIdeas,
  listContentFromTitle,
  listDetailTabs,
  listSectionIcon,
  listSectionOf,
  listSectionRemovedMessage,
  listSectionsSchema,
  listShareSettingsAad,
  listShareSettingsPayload,
  mergeListSections,
  parseListItemContent,
  parseListSectionHex,
  parseListShareSettings,
  removeListSection,
  resolveListSections,
  unusedListSectionColor,
  type ListIdea,
  type ListSection,
} from "../index";

const hikes: ListSection = { id: "a".repeat(32), label: "Hikes", color: "teal" };
const books: ListSection = { id: "b".repeat(32), label: "Books", color: "indigo" };
const at = new Date("2026-12-07T12:00:00.000Z");
const idea = (id: string, kind: string): ListIdea => ({
  id,
  shareId: null,
  content: listContentFromTitle(id, kind),
  createdAt: at,
  updatedAt: at,
});

describe("list sections", () => {
  it("keeps saved order and puts back any built-in section the saved list lacks", () => {
    const sections = resolveListSections([hikes, { id: "watch", label: "Films", color: "red" }, hikes]);
    expect(sections.map((section) => section.id)).toEqual([hikes.id, "watch", "date", "play", "cook"]);
    expect(sections[1]).toEqual({ id: "watch", label: "Films", color: "red" });
    expect(resolveListSections(undefined)).toEqual(DEFAULT_LIST_SECTIONS);
  });

  it("shows ideas of a removed section in Dates", () => {
    const sections = resolveListSections([hikes]);
    const ideas = [idea("x", hikes.id), idea("y", books.id), idea("z", "date")];
    expect(listSectionOf(sections, books.id).id).toBe("date");
    expect(countListIdeasBySection(ideas, sections)).toEqual({ [hikes.id]: 1, date: 2 });
    expect(groupListIdeas(ideas, "date", sections).idea.map(({ id }) => id).sort()).toEqual(["y", "z"]);
    expect(groupListIdeas(ideas, hikes.id, sections).idea.map(({ id }) => id)).toEqual(["x"]);
  });

  it("makes each change idempotent and never removes a built-in section", () => {
    const added = addListSection(DEFAULT_LIST_SECTIONS, hikes);
    expect(addListSection(added, hikes)).toEqual(added);
    expect(addListSection(added, books, 1).map((section) => section.id)[1]).toBe(books.id);
    expect(changeListSection(added, "cook", { color: "lime" }).find((section) => section.id === "cook")?.color).toBe("lime");
    expect(removeListSection(added, "watch")).toEqual(added);
    expect(removeListSection(added, hikes.id)).toEqual(DEFAULT_LIST_SECTIONS);
  });

  it("merges without losing a section, the first list winning", () => {
    const ours = resolveListSections([{ id: "date", label: "Us", color: "pink" }, hikes]);
    const theirs = resolveListSections([books, { id: "date", label: "Dates", color: "rose" }]);
    const merged = mergeListSections(ours, theirs);
    expect(merged.map((section) => section.id)).toEqual(["date", hikes.id, "watch", "play", "cook", books.id]);
    expect(merged[0]?.label).toBe("Us");
  });

  it("says where a removed section's ideas went, by Dates' own name", () => {
    const sections = changeListSection(DEFAULT_LIST_SECTIONS, "date", { label: "Us" });
    expect(listSectionRemovedMessage(sections, hikes, 0)).toBe("Hikes removed.");
    expect(listSectionRemovedMessage(sections, hikes, 1)).toBe("Hikes removed. Its idea moved to Us.");
    expect(listSectionRemovedMessage(sections, hikes, 3)).toBe("Hikes removed. Its 3 ideas moved to Us.");
  });

  it("picks a colour no section uses yet", () => {
    expect(DEFAULT_LIST_SECTIONS.map((section) => section.color)).not.toContain(unusedListSectionColor(DEFAULT_LIST_SECTIONS));
  });

  it("accepts only built-in kinds and client-made ids, within the limits", () => {
    expect(listSectionsSchema.safeParse([hikes]).success).toBe(true);
    expect(listSectionsSchema.safeParse([{ ...hikes, id: "hikes" }]).success).toBe(false);
    expect(listSectionsSchema.safeParse([{ ...hikes, label: " " }]).success).toBe(false);
    expect(listSectionsSchema.safeParse([{ ...hikes, color: "#5E8C6A", icon: "mountain" }]).success).toBe(true);
    expect(listSectionsSchema.safeParse([{ ...hikes, color: "#5e8c6a" }]).success).toBe(false);
    expect(listSectionsSchema.safeParse([{ ...hikes, color: "#F00" }]).success).toBe(false);
    expect(listSectionsSchema.safeParse([{ ...hikes, icon: "rocket" }]).success).toBe(false);
    const many = Array.from({ length: LIST_SECTIONS_MAX + 1 }, (_, index) => ({ ...hikes, id: index.toString(16).padStart(32, "0") }));
    expect(listSectionsSchema.safeParse(many).success).toBe(false);
  });

  it("reads a typed hex colour only as six digits, with or without its #", () => {
    expect(parseListSectionHex(" 5e8c6a ")).toBe("#5E8C6A");
    expect(parseListSectionHex("#5E8C6A")).toBe("#5E8C6A");
    expect(parseListSectionHex("#5E8C6")).toBeNull();
    expect(parseListSectionHex("##5E8C6A")).toBeNull();
    expect(parseListSectionHex("5E8C6G")).toBeNull();
  });

  it("gives a section without an icon its kind's, and one of the user's own a star", () => {
    expect(listSectionIcon({ id: "play", label: "Play", color: "emerald" })).toBe("gamepad");
    expect(listSectionIcon(hikes)).toBe("star");
    expect(listSectionIcon({ ...hikes, icon: "mountain" })).toBe("mountain");
  });

  it("files an idea under a section of the user's own, which keeps only notes", () => {
    const content = parseListItemContent(listContentFromTitle("Ridge walk", hikes.id));
    expect(content?.kind).toBe(hikes.id);
    expect(content && listDetailTabs(content)).toEqual(["notes"]);
    expect(parseListItemContent(listContentFromTitle("Ridge walk", "hiking"))).toBeNull();
  });

  it("reads a shared list's sealed sections only in their own shape", () => {
    expect(parseListShareSettings(listShareSettingsPayload([hikes]))).toEqual([hikes]);
    expect(parseListShareSettings({ v: 2, sections: [hikes] })).toBeNull();
    expect(parseListShareSettings({ v: 1, sections: [hikes], extra: true })).toBeNull();
    expect(listShareSettingsAad("c".repeat(32))).toBe(`list-share-settings:v1:${"c".repeat(32)}`);
  });
});
