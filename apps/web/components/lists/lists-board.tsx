"use client";

import { useEffect, useRef } from "react";
import { DndContext, DragOverlay, useDraggable, useDroppable } from "@dnd-kit/core";
import { Eye, EyeOff } from "lucide-react";
import {
  LIST_STAGE_LABELS,
  listSectionOf,
  type ListHideableStage,
  type ListIdea,
  type ListSection,
  type ListStage,
} from "@workspace/calendar-core";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { Button } from "@workspace/ui/components/ui/button";
import { MOTION_EASING, moveTo } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

import { type ListsState, type useListIdeas } from "@/hooks/use-lists";

import { BoardSearchButton, BoardSearchField, FoundIdeas, useBoardSearch, type BoardSearch } from "./board-search";
import { ListTile } from "./list-tile";
import { ListTileMenu, type TileActions } from "./list-tile-menu";
import { BOARD_DROP_ANIMATION, useBoardDrag } from "./use-board-drag";
import { useStageRails } from "./use-stage-rails";

const EMPTY_COLUMN: Record<ListStage, string> = {
  idea: "Paste a link or type an idea to start.",
  next: "Nothing picked yet.",
  doing: "Nothing in progress.",
  hold: "Nothing paused.",
  done: "Nothing finished yet.",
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

/** A hidden stage folded to a narrow rail in its place, showing its count; pressing it shows the stage again. */
function StageRail({ stage, count, onShow }: { stage: ListHideableStage; count: number; onShow: () => void }) {
  const label = LIST_STAGE_LABELS[stage];
  return (
    <button
      type="button"
      data-stage-rail={stage}
      onClick={onShow}
      aria-label={`Show ${label}, ${count === 1 ? "1 idea" : `${count} ideas`}`}
      className="flex h-fit w-11 cursor-pointer flex-col items-center gap-2.5 rounded-2xl bg-hover/40 py-3 text-[15px] font-[600] text-foreground outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring @max-[560px]:w-full @max-[560px]:flex-row @max-[560px]:px-3 @max-[560px]:py-2"
    >
      <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      <span className="[writing-mode:vertical-rl] @max-[560px]:[writing-mode:horizontal-tb]">{label}</span>
    </button>
  );
}

function HideStageButton({ stage, hidden, count, onToggle }: { stage: ListHideableStage; hidden: boolean; count: number; onToggle: () => void }) {
  const label = LIST_STAGE_LABELS[stage];
  return (
    <Button type="button" variant="ghost" size="sm" onClick={onToggle} data-stage-toggle={stage} className="text-muted-foreground">
      {hidden ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
      {hidden ? `Show ${label} · ${count}` : `Hide ${label}`}
    </Button>
  );
}

/** The board's title, what hides its stages and the cat, or the search field in their place. */
function BoardHeader({
  sectionLabel,
  ready,
  search,
  count,
  cat,
  children,
}: {
  sectionLabel: string | null;
  ready: boolean;
  search: BoardSearch;
  count: number;
  cat: React.ReactNode;
  children: React.ReactNode;
}) {
  const searching = search.text !== null;
  const searchLabel = sectionLabel ? `Search ${sectionLabel}` : "Search your lists";
  return (
    <header className="flex shrink-0 flex-wrap items-baseline gap-x-2.5 px-6 pt-5 pb-3">
      <h1 className={searching ? "sr-only" : "text-[26px] leading-8 font-[650] text-foreground"}>{sectionLabel ?? "Lists"}</h1>
      {!ready ? null : searching ? (
        <BoardSearchField search={search} label={searchLabel} />
      ) : (
        <>
          <span className="text-[14px] text-muted-foreground tabular-nums">{count === 1 ? "1 idea" : `${count} ideas`}</span>
          <div className="ml-auto flex items-center gap-1 self-center max-md:order-last max-md:-ml-3 max-md:w-full">{children}</div>
        </>
      )}
      {ready ? (
        <div className="flex items-center gap-1 self-center max-md:ml-auto">
          {searching ? null : cat}
          <BoardSearchButton search={search} label={searchLabel} />
        </div>
      ) : null}
    </header>
  );
}

/** The five stages side by side, with tiles dragged between them; Ideas, the biggest pile, is a two-column mosaic. A search gathers what it finds in their place. */
export function ListsBoard({
  state,
  ideas,
  kind,
  sections,
  selectedId,
  update,
  onOpen,
  onDelete,
  onShowAll,
  onRetry,
  cat,
}: {
  state: ListsState;
  ideas: ListIdea[];
  kind: string | null;
  sections: readonly ListSection[];
  selectedId: string | null;
  update: Pick<ReturnType<typeof useListIdeas>["update"], "mutate" | "mutateAsync">;
  onOpen: (id: string) => void;
  onDelete: (idea: ListIdea) => void;
  onShowAll: () => void;
  onRetry: () => void;
  cat: React.ReactNode;
}) {
  const { groups, boardRef, active, activeId, justDropped, context } = useBoardDrag(ideas, kind, sections, update);
  const sheetRef = useRef<HTMLElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const search = useBoardSearch(ideas, kind, sections, areaRef);
  const reducedMotion = usePrefersReducedMotion();
  const open = (id: string) => {
    if (!justDropped()) onOpen(id);
  };
  const actions: TileActions = { onOpen: open, onSave: (id, content) => update.mutate({ id, content }), onDelete };
  const { hidden, shown, slots, columns, toggle } = useStageRails(sheetRef, boardRef);
  const count = shown.reduce((total, stage) => total + groups[stage].length, 0);
  const sectionLabel = kind ? listSectionOf(sections, kind).label : null;
  return (
    <section
      ref={sheetRef}
      aria-label="Lists board"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col rounded-sheet bg-card max-md:rounded-t-[30px] max-md:rounded-b-none", search.text !== null && "max-md:min-h-dvh")}
    >
      <BoardHeader sectionLabel={sectionLabel} ready={state === "ready"} search={search} count={count} cat={cat}>
        {(["hold", "done"] as const).map((stage) => (
          <HideStageButton key={stage} stage={stage} hidden={hidden(stage)} count={groups[stage].length} onToggle={() => toggle(stage)} />
        ))}
      </BoardHeader>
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
          <div ref={areaRef} className="@container min-h-0 flex-1 overflow-auto overscroll-contain px-6 pb-6 [scrollbar-width:thin]">
            {search.query ? (
              <FoundIdeas search={search} sectionLabel={sectionLabel} sections={sections} selectedId={selectedId} actions={actions} onShowAll={onShowAll} />
            ) : (
              <div ref={boardRef} style={{ "--board-columns": columns } as React.CSSProperties} className="grid grid-cols-(--board-columns) gap-4 @max-[560px]:grid-cols-1 @min-[560px]:min-h-full">
                {slots.map((slot) =>
                  "rails" in slot ? (
                    <div key="rails" className="flex flex-col gap-2">
                      {slot.rails.map((stage) => (
                        <StageRail key={stage} stage={stage} count={groups[stage].length} onShow={() => toggle(stage)} />
                      ))}
                    </div>
                  ) : (
                    <BoardColumn
                      key={slot.stage}
                      stage={slot.stage}
                      ideas={groups[slot.stage]}
                      draggingId={activeId}
                      selectedId={selectedId}
                      sections={sections}
                      actions={actions}
                    />
                  ),
                )}
              </div>
            )}
          </div>
          <DragOverlay dropAnimation={reducedMotion ? null : BOARD_DROP_ANIMATION}>
            {active ? <LiftedTile idea={active} sections={sections} /> : null}
          </DragOverlay>
        </DndContext>
      ) : null}
    </section>
  );
}
