import { describe, expect, it, jest } from "@jest/globals";

jest.mock("../../lib/calendar-api-service", () => ({ calendarApiService: {} }));
let mockUndo: (() => void) | undefined;
jest.mock("@workspace/ui/lib/toast", () => ({
  toast: {
    error: jest.fn(),
    success: (_message: string, data?: { action?: { onClick: () => void } }) => {
      mockUndo = data?.action?.onClick;
    },
  },
}));

import { listContentFromTitle, type ListIdea } from "@workspace/calendar-core";
import { deleteListIdea, listsBoardState } from "../../hooks/use-lists";

const settled = { isPending: false, isError: false };

describe("listsBoardState", () => {
  it("waits for the unlock and the access check before saying anything", () => {
    expect(listsBoardState(false, { ...settled, data: true }, settled)).toBe("loading");
    expect(listsBoardState(true, { isPending: true, isError: false }, settled)).toBe("loading");
  });

  it("tells an account without Lists apart from a failed check", () => {
    expect(listsBoardState(true, { ...settled, data: false }, { isPending: true, isError: false })).toBe("unavailable");
    expect(listsBoardState(true, { isPending: false, isError: true }, settled)).toBe("error");
  });

  it("follows the ideas once access is granted", () => {
    const access = { ...settled, data: true };
    expect(listsBoardState(true, access, { isPending: true, isError: false })).toBe("loading");
    expect(listsBoardState(true, access, { isPending: false, isError: true })).toBe("error");
    expect(listsBoardState(true, access, settled)).toBe("ready");
  });
});

describe("deleteListIdea", () => {
  it("deletes the idea and puts the same sealed content back under its id on Undo", () => {
    const remove = { mutate: jest.fn() };
    const create = { mutate: jest.fn() };
    const content = listContentFromTitle("Picnic in the park", "date");
    const idea: ListIdea = { id: "a".repeat(32), shareId: null, content, createdAt: new Date(), updatedAt: new Date() };
    deleteListIdea({ remove, create }, idea);
    expect(remove.mutate).toHaveBeenCalledWith(idea.id);
    expect(mockUndo).toBeDefined();
    mockUndo?.();
    expect(create.mutate).toHaveBeenCalledWith({ id: idea.id, content });
  });
});
