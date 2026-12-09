"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DndContext, DragOverlay, useDraggable, useDroppable } from "@dnd-kit/core";
import { Eye, EyeOff } from "lucide-react";
import {
  LIST_STAGES,
  LIST_STAGE_LABELS,
  getErrorMessage,
  listSectionOf,
  type ListIdea,
  type ListItemContent,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { Button } from "@workspace/ui/components/ui/button";
import { MOTION_EASING, moveFrom, moveTo, slideFadeIn, slideFadeOut } from "@workspace/ui/lib/motion";
import { toast } from "@workspace/ui/lib/toast";
import { cn } from "@workspace/ui/lib/utils";

import { useListsPreferences, type ListsState, type useListIdeas } from "@/hooks/use-lists";

import { ListTile } from "./list-tile";
import { ListTileMenu } from "./list-tile-menu";
import { BOARD_DROP_ANIMATION, useBoardDrag } from "./use-board-drag";

const EMPTY_COLUMN: Record<ListStage, string> = {
  idea: "Paste a link or type an idea to start.",
  next: "Nothing picked yet.",
  doing: "Nothing in progress.",
  hold: "Nothing paused.",
  done: "Nothing finished yet.",
};

type TileActions = {
  onOpen: (id: string) => void;
  onSave: (id: string, content: ListItemContent) => void;
  onDelete: (idea: ListIdea) => void;
};

/** A tile that can be dragged to another stage; while dragged it stays behind as a faint gap. */
function DraggableTile({
  idea,
  stage,
  dragging,
  selected,
  sections,
  actions,
}: {
  idea: ListIdea;
  stage: ListStage;
  dragging: boolean;
  selected: boolean;
  sections: readonly ListSection[];
  actions: TileActions;
}) {
  const { setNodeRef, listeners } = useDraggable({ id: idea.id, disabled: !idea.content });
  return (
    <li
      ref={setNodeRef}
      data-idea-id={idea.id}
      {...listeners}
      className={stage === "idea" ? "mb-2 break-inside-avoid" : undefined}
    >
      <ListTileMenu
        idea={idea}
        save={(content) => actions.onSave(idea.id, content)}
        onOpen={actions.onOpen}
        onDelete={actions.onDelete}
      >
        <div className={cn("transition-opacity duration-150", dragging && "opacity-40")}>
          <ListTile idea={idea} sections={sections} selected={selected} onOpen={actions.onOpen} />
        </div>
      </ListTileMenu>
    </li>
  );
}

/** The tile under the pointer, lifted a little as it is picked up. */
function LiftedTile({ idea, sections }: { idea: ListIdea; sections: readonly ListSection[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tile = ref.current;
    if (!tile) return;
    const lift = moveTo(tile, { scale: 1.03 }, { duration: 150, easing: MOTION_EASING.soft });
    return () => lift?.cancel();
  }, []);
  return (
    <div ref={ref} className="cursor-grabbing rounded-2xl shadow-md">
      <ListTile idea={idea} sections={sections} selected={false} onOpen={() => undefined} />
    </div>
  );
}

function BoardColumn({
  stage,
  ideas,
  draggingId,
  selectedId,
  sections,
  actions,
}: {
  stage: ListStage;
  ideas: ListIdea[];
  draggingId: string | null;
  selectedId: string | null;
  sections: readonly ListSection[];
  actions: TileActions;
}) {
  const headingId = `lists-column-${stage}`;
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <section
      ref={setNodeRef}
      data-stage={stage}
      aria-labelledby={headingId}
      className={cn(
        "-m-2 flex min-w-0 flex-col rounded-2xl p-2 transition-colors duration-150",
        isOver && draggingId ? "bg-hover/50" : undefined,
      )}
    >
      <h2 id={headingId} className="flex h-8 items-center gap-2 text-[15px] font-[600] text-foreground">
        {LIST_STAGE_LABELS[stage]}
        <span className="font-normal text-muted-foreground tabular-nums">{ideas.length}</span>
      </h2>
      {ideas.length === 0 ? (
        <p className="pt-1 text-[13.5px] text-muted-foreground">{EMPTY_COLUMN[stage]}</p>
      ) : (
        <ul className={cn("mt-1", stage === "idea" ? "columns-2 gap-2" : "flex flex-col gap-2")}>
          {ideas.map((idea) => (
            <DraggableTile
              key={idea.id}
              idea={idea}
              stage={stage}
              dragging={idea.id === draggingId}
              selected={idea.id === selectedId}
              sections={sections}
              actions={actions}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function BoardStatus({ children }: { children: React.ReactNode }) {
  return <div className="px-6 pt-2 text-[14px] text-muted-foreground">{children}</div>;
}

const STAGES_WITHOUT_DONE = LIST_STAGES.filter((stage) => stage !== "done");

function columnRects(board: HTMLElement | null) {
  const columns = board ? Array.from(board.querySelectorAll<HTMLElement>("[data-stage]")) : [];
  return new Map(columns.map((column) => [column.dataset.stage ?? "", column.getBoundingClientRect()]));
}

/** Whether Done is hidden, saved with the account; the other columns glide into the room it leaves or gives back. */
function useHideDone(boardRef: React.RefObject<HTMLDivElement | null>) {
  const { preferences, save } = useListsPreferences();
  // Shown at once while the save is on its way, so the columns can glide; the saved value takes over when it lands.
  const [pending, setPending] = useState<boolean | null>(null);
  const hidden = pending ?? preferences.hideDone === true;
  const before = useRef<Map<string, DOMRect> | null>(null);
  useLayoutEffect(() => {
    const rects = before.current;
    before.current = null;
    if (!rects) return;
    for (const column of boardRef.current?.querySelectorAll<HTMLElement>("[data-stage]") ?? []) {
      const from = rects.get(column.dataset.stage ?? "");
      const x = from ? from.left - column.getBoundingClientRect().left : 0;
      if (!from) slideFadeIn(column, { y: 6 }, { duration: 200, delay: 120 });
      else if (Math.abs(x) > 0.5) moveFrom(column, { x }, { duration: 320, easing: MOTION_EASING.soft });
    }
  }, [boardRef, hidden]);
  const apply = (next: boolean) => {
    before.current = columnRects(boardRef.current);
    setPending(next);
    save({ hideDone: next })
      .finally(() => setPending(null))
      .catch((error: unknown) => toast.error(getErrorMessage(error, "Lists settings could not be saved.")));
  };
  const toggle = () => {
    const done = boardRef.current?.querySelector<HTMLElement>('[data-stage="done"]');
    const fade = !hidden && done ? slideFadeOut(done, { y: 6 }, { duration: 140 }) : null;
    if (fade) fade.onfinish = () => apply(true);
    else apply(!hidden);
  };
  const stages: readonly ListStage[] = hidden ? STAGES_WITHOUT_DONE : LIST_STAGES;
  const columns = hidden ? "grid-cols-[minmax(340px,2fr)_repeat(3,minmax(200px,1fr))]" : "grid-cols-[minmax(280px,1.5fr)_repeat(4,minmax(150px,1fr))]";
  return { hidden, stages, columns, toggle };
}

function HideDoneButton({ hidden, count, onToggle }: { hidden: boolean; count: number; onToggle: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" onClick={onToggle} className="ml-auto self-center text-muted-foreground">
      {hidden ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
      {hidden ? `Show Done · ${count}` : "Hide Done"}
    </Button>
  );
}

/** The five stages side by side, with tiles dragged between them; Ideas, the biggest pile, is a two-column mosaic. */
export function ListsBoard({
  state,
  ideas,
  kind,
  sections,
  selectedId,
  update,
  onOpen,
  onDelete,
  onRetry,
  className,
}: {
  state: ListsState;
  ideas: ListIdea[];
  kind: string | null;
  sections: readonly ListSection[];
  selectedId: string | null;
  update: Pick<ReturnType<typeof useListIdeas>["update"], "mutate">;
  onOpen: (id: string) => void;
  onDelete: (idea: ListIdea) => void;
  onRetry: () => void;
  className?: string;
}) {
  const { groups, boardRef, active, activeId, justDropped, context } = useBoardDrag(ideas, kind, sections, update);
  const reducedMotion = usePrefersReducedMotion();
  const open = (id: string) => {
    if (!justDropped()) onOpen(id);
  };
  const actions: TileActions = { onOpen: open, onSave: (id, content) => update.mutate({ id, content }), onDelete };
  const { hidden, stages, columns, toggle } = useHideDone(boardRef);
  const shown = stages.reduce((total, stage) => total + groups[stage].length, 0);
  return (
    <section
      aria-label="Lists board"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col rounded-sheet bg-card max-md:rounded-t-[30px] max-md:rounded-b-none", className)}
    >
      <header className="flex shrink-0 items-baseline gap-2.5 px-6 pt-5 pb-3">
        <h1 className="text-[26px] leading-8 font-[650] text-foreground">{kind ? listSectionOf(sections, kind).label : "Lists"}</h1>
        {state === "ready" ? (
          <>
            <span className="text-[14px] text-muted-foreground tabular-nums">{shown === 1 ? "1 idea" : `${shown} ideas`}</span>
            <HideDoneButton hidden={hidden} count={groups.done.length} onToggle={toggle} />
          </>
        ) : null}
      </header>
      {state === "unavailable" ? <BoardStatus>Lists aren&apos;t turned on for this account.</BoardStatus> : null}
      {state === "error" ? (
        <BoardStatus>
          Your lists could not be loaded.{" "}
          <button type="button" onClick={onRetry} className="cursor-pointer rounded-sm text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            Try again
          </button>
        </BoardStatus>
      ) : null}
      {state === "ready" ? (
        <DndContext {...context}>
          <div className="@container min-h-0 flex-1 overflow-auto overscroll-contain px-6 pb-6 [scrollbar-width:thin]">
            <div ref={boardRef} className={cn("grid gap-4 @max-[560px]:grid-cols-1", columns)}>
              {stages.map((stage) => (
                <BoardColumn
                  key={stage}
                  stage={stage}
                  ideas={groups[stage]}
                  draggingId={activeId}
                  selectedId={selectedId}
                  sections={sections}
                  actions={actions}
                />
              ))}
            </div>
          </div>
          <DragOverlay dropAnimation={reducedMotion ? null : BOARD_DROP_ANIMATION}>
            {active ? <LiftedTile idea={active} sections={sections} /> : null}
          </DragOverlay>
        </DndContext>
      ) : null}
    </section>
  );
}
