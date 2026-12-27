/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it } from "@jest/globals";
import { QueryClient, QueryClientProvider, useMutation, type UseMutationResult } from "@tanstack/react-query";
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
const saves: (() => void)[] = [];
const client = new QueryClient();
let update: UseMutationResult<void, Error, unknown>;
let root: Root;
let drag: Omit<ReturnType<typeof useBoardDrag>, "boardRef">;

function Board({ ideas }: { ideas: ListIdea[] }) {
  const mutation = useMutation<void, Error, unknown>({ mutationFn: () => new Promise((resolve) => saves.push(resolve)) });
  const { boardRef, ...value } = useBoardDrag(ideas, null, DEFAULT_LIST_SECTIONS, mutation as never);
  React.useEffect(() => {
    drag = value;
    update = mutation;
  });
  return <div ref={boardRef} />;
}

const show = (...ideas: ListIdea[]) => act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Board ideas={ideas} />
      </QueryClientProvider>,
    ),
  );
const flush = () => new Promise((resolve) => setTimeout(resolve));
const settle = (save: number) =>
  act(async () => {
    saves[save]?.();
    await flush();
  });
const shown = () => drag.groups.next.map(({ id }) => id);
const pickUp = (id: string) =>
  act(() =>
    drag.context.onDragStart({ active: { id }, activatorEvent: new MouseEvent("mousedown", { clientX: 1, clientY: 1 }) } as unknown as DragStartEvent),
  );
/** Without a layout every point is before the first tile, so the idea lands at the top. */
const dropOnTop = async (id: string) => {
  act(() => drag.context.onDragMove({ over: { id: "next" }, delta: { x: 0, y: 0 } } as unknown as DragMoveEvent));
  act(() => drag.context.onDragEnd({ active: { id }, over: { id: "next" } } as unknown as DragEndEvent));
  await act(flush);
};

beforeEach(() => {
  saves.length = 0;
  root = createRoot(document.createElement("div"));
  show(idea("a", 1), idea("b", 2), idea("c", 3));
});
afterEach(() => act(() => root.unmount()));

it("follows a reorder from another device once its own drop is saved", async () => {
  pickUp("c");
  await dropOnTop("c");
  expect(shown()).toEqual(["c", "a", "b"]);
  show(idea("c", 0), idea("a", 1), idea("b", 2));
  await settle(0);
  expect(shown()).toEqual(["c", "a", "b"]);
  show(idea("a", 1), idea("b", 2), idea("c", 9));
  expect(shown()).toEqual(["a", "b", "c"]);
});

it("keeps a tile picked up while the drop before it is still being saved", async () => {
  pickUp("c");
  await dropOnTop("c");
  show(idea("c", 0), idea("a", 1), idea("b", 2));
  pickUp("b");
  await settle(0);
  await dropOnTop("b");
  expect(shown()).toEqual(["b", "c", "a"]);
});

it("follows a reorder from another device when another idea is changed before its own drop is saved", async () => {
  pickUp("c");
  await dropOnTop("c");
  act(() => update.mutate({ id: "a" }));
  await act(flush);
  await settle(0);
  show(idea("a", 1), idea("b", 2), idea("c", 9));
  expect(shown()).toEqual(["a", "b", "c"]);
});

it("moves the gap back home outside every stage, where letting go puts the idea back", async () => {
  pickUp("c");
  act(() => drag.context.onDragMove({ over: { id: "doing" }, delta: { x: 0, y: 0 } } as unknown as DragMoveEvent));
  expect(drag.groups.doing.map(({ id }) => id)).toEqual(["c"]);
  act(() => drag.context.onDragMove({ over: null, delta: { x: 0, y: 0 } } as unknown as DragMoveEvent));
  expect(drag.groups.doing).toEqual([]);
  expect(shown()).toEqual(["a", "b", "c"]);
  act(() => drag.context.onDragEnd({ active: { id: "c" }, over: null } as unknown as DragEndEvent));
  await act(flush);
  expect(saves).toHaveLength(0);
});
