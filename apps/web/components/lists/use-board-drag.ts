"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  MouseSensor,
  TouchSensor,
  defaultDropAnimationSideEffects,
  pointerWithin,
  useSensor,
  useSensors,
  type Announcements,
  type DragCancelEvent,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type DropAnimation,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { getEventCoordinates } from "@dnd-kit/utilities";
import {
  LIST_STAGES,
  LIST_STAGE_LABELS,
  groupListIdeas,
  listOrderAt,
  listOrderKey,
  withListMove,
  withListPlace,
  type ListIdea,
  type ListSection,
  type ListMove,
  type ListStage,
} from "@workspace/calendar-core";
import { MOTION_EASING, moveFrom, slideFadeIn } from "@workspace/ui/lib/motion";

import type { useListIdeas } from "@/hooks/use-lists";

const GLIDE_MS = 220;
/** A click that ends a drag is the drop, not a request to open the idea. */
const CLICK_AFTER_DROP_MS = 250;

export const BOARD_DROP_ANIMATION: DropAnimation = {
  duration: GLIDE_MS,
  easing: MOTION_EASING.soft,
  sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: "0" } } }),
};

type Update = Pick<ReturnType<typeof useListIdeas>["update"], "mutateAsync">;

function isStage(value: UniqueIdentifier | undefined): value is ListStage {
  return typeof value === "string" && (LIST_STAGES as readonly string[]).includes(value);
}

function tileRects(root: HTMLElement | null) {
  const tiles = root ? Array.from(root.querySelectorAll<HTMLElement>("[data-idea-id]")) : [];
  return new Map(tiles.map((tile) => [tile.dataset.ideaId ?? "", tile.getBoundingClientRect()]));
}

function glide(tile: HTMLElement, from: DOMRect, gapId: string | null) {
  for (const running of tile.getAnimations()) running.cancel();
  if (tile.dataset.ideaId === gapId) {
    slideFadeIn(tile, { scale: 0.96 }, { duration: GLIDE_MS, easing: MOTION_EASING.soft });
    return;
  }
  const to = tile.getBoundingClientRect();
  const x = from.left - to.left;
  const y = from.top - to.top;
  if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) moveFrom(tile, { x, y }, { duration: GLIDE_MS, easing: MOTION_EASING.soft });
}

type Point = { x: number; y: number };

/** How many of the other tiles in a stage sit before a board point, read down then across like the list itself. */
function slotIndex(board: HTMLElement, stage: ListStage, activeId: string, point: Point) {
  const list = board.querySelector<HTMLElement>(`[data-stage="${stage}"] ul`);
  if (!list) return 0;
  const origin = board.getBoundingClientRect();
  const bounds = list.getBoundingClientRect();
  const x = Math.min(Math.max(point.x + origin.left, bounds.left + 1), bounds.right - 1);
  const y = point.y + origin.top;
  let index = 0;
  for (const tile of list.querySelectorAll<HTMLElement>("[data-idea-id]")) {
    if (tile.dataset.ideaId === activeId) continue;
    const rect = tile.getBoundingClientRect();
    if (rect.right < x || (rect.left <= x && rect.top + rect.height / 2 < y)) index += 1;
  }
  return index;
}

/** Call the returned capture just before a move; once the new layout has painted each tile but `skip` glides there from where it was. */
export function useTileGlide(root: RefObject<HTMLElement | null>, layout: string, gapId: string | null) {
  const before = useRef<Map<string, DOMRect> | null>(null);
  useLayoutEffect(() => {
    const rects = before.current;
    before.current = null;
    if (!rects || !root.current) return;
    for (const tile of root.current.querySelectorAll<HTMLElement>("[data-idea-id]")) {
      const from = rects.get(tile.dataset.ideaId ?? "");
      if (from) glide(tile, from, gapId);
    }
  }, [root, layout, gapId]);
  return (skip?: string) => {
    const rects = tileRects(root.current);
    if (skip) rects.delete(skip);
    before.current = rects;
  };
}

/** Dragging tiles within and between stages: the dragged idea leaves a gap where it would land and is saved in that place on drop. */
export function useBoardDrag(ideas: ListIdea[], kind: string | null, sections: readonly ListSection[], update: Update) {
  const [move, setMove] = useState<ListMove | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const droppedAt = useRef(0);
  // Board coordinates stay right while the board scrolls, since dnd-kit's delta includes the scroll.
  const pickedAt = useRef<Point | null>(null);
  const home = useRef<{ stage: ListStage; index: number; order: number } | null>(null);
  const groups = groupListIdeas(withListMove(ideas, move), kind, sections);
  const layout = LIST_STAGES.map((stage) => groups[stage].map((idea) => idea.id).join(",")).join("|");
  const capture = useTileGlide(boardRef, layout, activeId);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );

  const find = (id: UniqueIdentifier) => ideas.find((idea) => idea.id === id);
  const title = (id: UniqueIdentifier) => find(id)?.content?.title ?? "Idea";
  // The drop animation flies the lifted tile home, so the tile itself does not glide.
  const putBack = (id: UniqueIdentifier) => {
    capture(String(id));
    setMove(null);
  };

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const idea = find(active.id);
    const content = idea?.content;
    if (!idea || !content) return;
    const point = getEventCoordinates(activatorEvent);
    const board = boardRef.current?.getBoundingClientRect();
    pickedAt.current = point && board ? { x: point.x - board.left, y: point.y - board.top } : null;
    const order = listOrderKey(idea);
    home.current = { stage: content.stage, index: groups[content.stage].indexOf(idea), order };
    setActiveId(idea.id);
    setMove({ id: idea.id, stage: content.stage, order, at: new Date().toISOString() });
  };

  const onDragMove = ({ over, delta }: DragMoveEvent) => {
    const board = boardRef.current;
    const start = pickedAt.current;
    const from = home.current;
    if (!move || !board || !start || !from) return;
    // Let go outside every stage it is put back, so its gap goes home too.
    let { stage, order } = from;
    if (isStage(over?.id)) {
      stage = over.id;
      const index = slotIndex(board, stage, move.id, { x: start.x + delta.x, y: start.y + delta.y });
      const others = groups[stage].filter((idea) => idea.id !== move.id);
      if (stage !== from.stage || index !== from.index) order = listOrderAt(others, index, Date.parse(move.at));
    }
    if (stage === move.stage && order === move.order) return;
    capture();
    setMove({ ...move, stage, order });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    droppedAt.current = Date.now();
    const content = find(active.id)?.content;
    const start = home.current;
    if (!move || !content || !start || !isStage(over?.id) || (move.stage === start.stage && move.order === start.order)) {
      putBack(active.id);
      return;
    }
    // Callbacks passed to mutate are dropped when another change starts first.
    void update
      .mutateAsync({ id: move.id, content: withListPlace(content, move) })
      .catch(() => undefined)
      .finally(() => setMove((current) => (current === move ? null : current)));
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
    onDragOver: ({ active, over }) => (isStage(over?.id) ? `${title(active.id)} is over ${LIST_STAGE_LABELS[over.id]}.` : undefined),
    onDragEnd: ({ active, over }) =>
      isStage(over?.id) ? `${title(active.id)} moved to ${LIST_STAGE_LABELS[over.id]}.` : `${title(active.id)} put back.`,
    onDragCancel: ({ active }) => `${title(active.id)} put back.`,
  };

  return {
    groups,
    boardRef,
    active: activeId ? (find(activeId) ?? null) : null,
    activeId,
    justDropped: () => Date.now() - droppedAt.current < CLICK_AFTER_DROP_MS,
    context: {
      sensors,
      collisionDetection: pointerWithin,
      accessibility: { announcements },
      onDragStart,
      onDragMove,
      onDragEnd,
      onDragCancel: ({ active }: DragCancelEvent) => {
        setActiveId(null);
        putBack(active.id);
      },
    },
  };
}
