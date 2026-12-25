/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { DragEndEvent, DragMoveEvent, DragStartEvent } from "@dnd-kit/core";
import { createRoot, type Root } from "react-dom/client";
import { DEFAULT_LIST_SECTIONS, listContentFromTitle, type ListIdea } from "@workspace/calendar-core";
import { useBoardDrag } from "@/components/lists/use-board-drag";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const idea = (id: string, order: number): ListIdea => ({
  id,
  shareId: null,
  content: { ...listContentFromTitle(id, "watch"), stage: "next", order },
  createdAt: new Date(0),
  updatedAt: new Date(0),
});
type Save = { settle: () => void };
const saves: Save[] = [];
const mutate = jest.fn((_change: unknown, options?: { onSettled?: (...args: never[]) => void }) => {
  saves.push({ settle: () => options?.onSettled?.() });
});
let root: Root;
let drag: Omit<ReturnType<typeof useBoardDrag>, "boardRef">;

function Board({ ideas }: { ideas: ListIdea[] }) {
  const { boardRef, ...value } = useBoardDrag(ideas, null, DEFAULT_LIST_SECTIONS, { mutate } as never);
  React.useEffect(() => {
    drag = value;
  });
  return <div ref={boardRef} />;
}

const show = (...ideas: ListIdea[]) => act(() => root.render(<Board ideas={ideas} />));
const shown = () => drag.groups.next.map(({ id }) => id);
const pickUp = (id: string) =>
  act(() =>
    drag.context.onDragStart({ active: { id }, activatorEvent: new MouseEvent("mousedown", { clientX: 1, clientY: 1 }) } as unknown as DragStartEvent),
  );
/** Without a layout every point is before the first tile, so the idea lands at the top. */
const dropOnTop = (id: string) => {
  act(() => drag.context.onDragMove({ over: { id: "next" }, delta: { x: 0, y: 0 } } as unknown as DragMoveEvent));
  act(() => drag.context.onDragEnd({ active: { id }, over: { id: "next" } } as unknown as DragEndEvent));
};

beforeEach(() => {
  saves.length = 0;
  root = createRoot(document.createElement("div"));
  show(idea("a", 1), idea("b", 2), idea("c", 3));
});
afterEach(() => act(() => root.unmount()));

it("follows a reorder from another device once its own drop is saved", () => {
  pickUp("c");
  dropOnTop("c");
  expect(shown()).toEqual(["c", "a", "b"]);
  show(idea("c", 0), idea("a", 1), idea("b", 2));
  act(() => saves[0]?.settle());
  expect(shown()).toEqual(["c", "a", "b"]);
  show(idea("a", 1), idea("b", 2), idea("c", 9));
  expect(shown()).toEqual(["a", "b", "c"]);
});

it("keeps a tile picked up while the drop before it is still being saved", () => {
  pickUp("c");
  dropOnTop("c");
  show(idea("c", 0), idea("a", 1), idea("b", 2));
  pickUp("b");
  act(() => saves[0]?.settle());
  dropOnTop("b");
  expect(shown()).toEqual(["b", "c", "a"]);
});
