import type { MailSwipeAction } from "@workspace/calendar-core";
import {
  resolveMailSwipeAccessibilityActions,
  resolveMailSwipeSpec,
  type MailSwipeHandlers,
  type MailSwipeRowState,
} from "./mail-swipe-actions";

const row: MailSwipeRowState = { ids: ["a", "b"], latestId: "b", read: false, flagged: true };

function handlers(overrides: Partial<MailSwipeHandlers> = {}): MailSwipeHandlers {
  return {
    onToggleRead: jest.fn(),
    onTrash: jest.fn(),
    onArchive: jest.fn(),
    onToggleStar: jest.fn(),
    onMove: jest.fn(),
    ...overrides,
  };
}

function names(right: MailSwipeAction, left: MailSwipeAction, available = handlers()) {
  return resolveMailSwipeAccessibilityActions(right, left, row, available).map(
    (spec) => spec.name,
  );
}

describe("mail swipe actions", () => {
  it("lists the configured swipes first and keeps read and trash", () => {
    expect(names("read", "trash")).toEqual(["read", "trash"]);
    expect(names("star", "archive")).toEqual(["star", "archive", "read", "trash"]);
    expect(names("none", "none")).toEqual(["read", "trash"]);
    expect(names("move", "move")).toEqual(["move", "read", "trash"]);
  });

  it("drops actions without a target on this row", () => {
    const inTrash = handlers({ onTrash: undefined, onArchive: undefined });
    expect(names("archive", "trash", inTrash)).toEqual(["read"]);
    expect(resolveMailSwipeSpec("archive", row, inTrash)).toBeUndefined();
    expect(resolveMailSwipeSpec("none", row, handlers())).toBeUndefined();
  });

  it("runs each action on the row's messages", () => {
    const available = handlers();
    resolveMailSwipeSpec("read", row, available)?.run();
    resolveMailSwipeSpec("star", row, available)?.run();
    resolveMailSwipeSpec("move", row, available)?.run();
    expect(available.onToggleRead).toHaveBeenCalledWith(["a", "b"], false);
    expect(available.onToggleStar).toHaveBeenCalledWith("b", true);
    expect(available.onMove).toHaveBeenCalledWith(["a", "b"]);
    expect(resolveMailSwipeSpec("trash", row, available)).toMatchObject({
      destructive: true,
      dismisses: true,
    });
    expect(resolveMailSwipeSpec("star", row, available)).toMatchObject({
      label: "Unstar",
      dismisses: false,
    });
  });
});
