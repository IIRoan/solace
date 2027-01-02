"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Cat as CatIcon, ChevronDown, RotateCcw, X } from "lucide-react";
import {
  LIST_CAT_DRAWING,
  LIST_CAT_GREETING,
  LIST_CAT_VERDICT,
  LIST_STAGE_LABELS,
  listCatRoom,
  listCatScene,
  type ListCatRoom,
  type ListCatTrack,
  type ListCatWish,
  type ListIdea,
  type ListSection,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { playScene } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

import { useListCat, type useListIdeas } from "@/hooks/use-lists";

import { ListTile } from "./list-tile";
import { SectionIcon } from "./lists-sidebar";

const HURRY_RATE = 6;

/** One drawing of the cat's, placed by its `box` in the cat's own measure. */
function CatShape({ box, unit, from = { left: 0, top: 0 }, children }: { box: { left: number; top: number; width: number; height: number }; unit: number; from?: { left: number; top: number }; children: ReactNode }) {
  const { left, top, width, height } = box;
  return (
    <svg viewBox={`${left} ${top} ${width} ${height}`} className="absolute fill-current" style={{ left: (left - from.left) * unit, top: (top - from.top) * unit, width: width * unit, height: height * unit }}>
      {children}
    </svg>
  );
}

/** A joint the scene turns; what it holds is placed from the middle of it. */
function CatJoint({ part, x, y, rest, children }: { part: string; x: number; y: number; rest: Record<string, string>; children: ReactNode }) {
  return (
    <span data-cat-part={part} className="absolute size-0" style={{ left: x, top: y, transform: rest[part] }}>
      {children}
    </span>
  );
}

/** The cat on the table, in parts that the scene moves; `rest` holds each where the scene starts. */
function Cat({ room, rest }: { room: ListCatRoom; rest: Record<string, string> }) {
  const { box, body, eyes, eye, arm, tail } = LIST_CAT_DRAWING;
  const unit = room.cat.width / box.width;
  const place = ({ x, y }: { x: number; y: number }) => ({ x: (x - box.left) * unit, y: (y - box.top) * unit });
  const { lid, pupil, radius } = eye;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute block text-cat-fur"
      style={{ left: room.cat.left, top: room.table.top - box.height * unit, width: room.cat.width, height: box.height * unit }}
    >
      {arm.parts.reduceRight<ReactNode>(
        (hand, shape, index) => (
          <CatJoint part={index ? "arm" : "shoulder"} x={index ? -arm.joint * unit : 0} y={0} rest={rest}>
            <CatShape box={shape} unit={unit}>
              <path d={shape.path} />
            </CatShape>
            {hand}
          </CatJoint>
        ),
        null,
      )}
      {tail.joints.reduceRight<ReactNode>(
        (tip, part, index) => (
          <CatJoint part={part} {...(index ? { x: tail.joint * unit, y: 0 } : place(tail))} rest={rest}>
            <span
              className="absolute rounded-full bg-current"
              style={{ left: (-tail.width / 2) * unit, top: (-tail.width / 2) * unit, width: (tail.joint + tail.width) * unit, height: tail.width * unit }}
            />
            {tip}
          </CatJoint>
        ),
        null,
      )}
      <CatShape box={box} unit={unit} from={box}>
        <path d={body} />
      </CatShape>
      {eyes.map((spot) => {
        const { x, y } = place(spot);
        return (
          <span key={spot.x} className="absolute size-0" style={{ left: x, top: y }}>
            <span className="absolute rounded-full bg-cat-eye" style={{ inset: -radius * unit }} />
            <span
              data-cat-part="pupil"
              className="absolute rounded-[50%] bg-current"
              style={{ left: (-pupil.width / 2) * unit, top: (-pupil.height / 2) * unit, width: pupil.width * unit, height: pupil.height * unit, transform: rest.pupil }}
            />
            <span data-cat-part="lid" className="absolute size-0" style={{ transform: rest.lid }}>
              <CatShape box={lid} unit={unit}>
                <path d={lid.path} />
              </CatShape>
            </span>
          </span>
        );
      })}
    </span>
  );
}

/** Wakes the cat from the board's top bar. */
export function CatButton({ ref, onClick }: { ref: RefObject<HTMLButtonElement | null>; onClick: () => void }) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Let the cat pick"
      title="Let the cat pick"
      onClick={onClick}
      className="size-[38px] shrink-0 rounded-[10px] text-foreground/85 max-md:size-11"
    >
      <CatIcon aria-hidden className="size-[19px]" />
    </Button>
  );
}

/** One choice in the cat's panel; greyed when it would leave the cat nothing. */
function Chip({ chosen, count, onClick, children }: { chosen: boolean; count: number; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      disabled={count === 0 && !chosen}
      onClick={onClick}
      className="flex h-11 max-w-full cursor-pointer items-center gap-1.5 rounded-[14px] bg-muted px-3.5 text-[14.5px] font-semibold text-foreground outline-none transition-colors duration-200 hover:bg-foreground/15 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:bg-muted disabled:opacity-40 aria-pressed:bg-foreground aria-pressed:text-background"
    >
      {children}
    </button>
  );
}

const FOLD_MOTION = "transition-transform duration-[460ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none";

/** Moves that shrink the panel to the pill: a rounded clip for each corner, then the content back to where it was. `--pill` is the pill's width; its 44px sit 68px above the panel's foot. */
const FOLDED = [
  "translate(calc((100% - var(--pill)) / 2), calc(100% - 112px))",
  "translateX(calc(var(--pill) - 100%))",
  "translateY(calc(44px - 100%))",
  "translateX(calc(100% - var(--pill)))",
  "translate(calc((var(--pill) - 100%) / 2), 68px)",
];

/** Unfolds from the pill by moving clips, since growing the panel itself would lay it out again every frame. */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return FOLDED.reduceRight<ReactNode>(
    (inside, folded, index) => (
      <div
        className={cn("flex min-h-0 flex-col", FOLD_MOTION, index < FOLDED.length - 1 ? "overflow-clip rounded-[28px]" : "bg-popover")}
        style={{ transform: open ? "none" : folded }}
      >
        {inside}
      </div>
    ),
    children,
  );
}

/** What the cat picks from: a pill naming it, which unfolds into a panel to choose a stage and a section. */
function CatChoices({ cat, open, onOpenChange, onPick }: {
  cat: ReturnType<typeof useListCat>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (wish: ListCatWish) => void;
}) {
  const [wanted, setWanted] = useState(cat.wish);
  const wish = open ? wanted : cat.wish;
  const pillRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const { stages, kinds, total } = cat.choices(wish);
  const kind = kinds.find((choice) => choice.kind === wish.kind) ?? kinds[0];
  const changed = wish.kind !== cat.wish.kind || wish.stage !== cat.wish.stage;

  useLayoutEffect(() => {
    panelRef.current?.style.setProperty("--pill", `${pillRef.current?.offsetWidth ?? 0}px`);
  });
  const show = () => {
    // What the button that opens it covers cannot hold the focus.
    flushSync(() => {
      setWanted(cat.wish);
      onOpenChange(true);
    });
    panelRef.current?.querySelector<HTMLElement>("[aria-pressed=true]")?.focus({ preventScroll: true });
  };
  const close = (pick: boolean) => {
    flushSync(() => {
      onOpenChange(false);
      if (pick && total > 0) onPick(wish);
    });
    pillRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <div inert={open} className="flex justify-center px-6 max-md:px-4">
        <Button
          ref={pillRef}
          variant="ghost"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={show}
          className="h-11 min-w-0 shrink gap-2 rounded-full bg-foreground/15 px-4 text-[15px] font-semibold text-foreground hover:bg-foreground/20 dark:hover:bg-foreground/20"
        >
          <span className="sr-only">The cat picks from: </span>
          <SectionIcon section={kind?.section ?? null} aria-hidden className="size-4" />
          <span className="truncate">{kind?.label}</span>
          <span aria-hidden className="size-1 shrink-0 rounded-full bg-current opacity-60" />
          <span>{wish.stage ? LIST_STAGE_LABELS[wish.stage] : "Any status"}</span>
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      </div>
      <button
        type="button"
        tabIndex={-1}
        inert={!open}
        aria-label="Close"
        onClick={() => close(changed)}
        className={cn("absolute inset-0 z-10 cursor-default bg-scrim transition-opacity duration-300 ease-out md:rounded-sheet", open ? "opacity-75" : "opacity-0")}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-label="What the cat picks from"
        inert={!open}
        data-vaul-no-drag
        onKeyDown={(event) => {
          if (event.key === "Escape") close(changed);
        }}
        className={cn(
          "absolute inset-x-3 bottom-[calc(var(--room-foot)-12px)] z-10 mx-auto flex max-h-[calc(100%-var(--room-foot))] max-w-[560px] flex-col transition-opacity max-md:max-w-[366px]",
          open ? "duration-75" : "opacity-0 delay-150 duration-150",
        )}
      >
        <Fold open={open}>
          <div className={cn("flex min-h-0 flex-col transition-opacity duration-200", open && "delay-75", !open && "opacity-0")}>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pt-[18px]">
              <h2 className="mx-1 mb-2 text-[13px] leading-[18px] font-semibold text-muted-foreground">Status</h2>
              <div role="group" aria-label="Status" className="flex flex-wrap gap-1.5">
                {stages.map(({ stage, label, count }) => (
                  <Chip key={label} chosen={stage === wish.stage} count={count} onClick={() => setWanted({ ...wish, stage })}>
                    {label}
                    <span className="min-w-[17px] text-center text-[12.5px] font-medium tabular-nums opacity-75">{count}</span>
                  </Chip>
                ))}
              </div>
              <h2 className="mx-1 mt-[18px] mb-2 text-[13px] leading-[18px] font-semibold text-muted-foreground">Kind</h2>
              <div role="group" aria-label="Kind" className="flex flex-wrap gap-1.5">
                {kinds.map(({ kind: id, label, section, count }) => (
                  <Chip key={id ?? "all"} chosen={id === wish.kind} count={count} onClick={() => setWanted({ ...wish, kind: id })}>
                    <SectionIcon section={section} aria-hidden className="size-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </Chip>
                ))}
              </div>
            </div>
            <div className="shrink-0 px-4 pt-[18px] pb-3">
              <Button disabled={total === 0} onClick={() => close(true)} className="h-12 w-full rounded-2xl text-[15px] tabular-nums shadow-none">
                {total === 1 ? "Pick the only one" : `Pick from ${total}`}
              </Button>
            </div>
          </div>
        </Fold>
      </div>
    </>
  );
}

function trackTransform({ x, y, rotate, scale }: ListCatTrack, point: number) {
  return `translate(${x?.[point] ?? 0}px, ${y?.[point] ?? 0}px) rotate(${rotate?.[point] ?? 0}deg) scale(${scale?.[point] ?? 1})`;
}

function trackKeyframes(track: ListCatTrack, duration: number): Keyframe[] {
  const pose = (point: number, offset: number): Keyframe => ({ offset, transform: trackTransform(track, point), ...(track.opacity ? { opacity: track.opacity[point] } : {}) });
  return [...track.at.map((at, point) => pose(point, at / duration)), pose(track.at.length - 1, 1)];
}

/** An idea dealt to the cat, hidden until the scene drops it on the table; the one it keeps comes in front of the cat. */
function TableTile({ idea, sections, room, kept }: { idea: ListIdea; sections: readonly ListSection[]; room: ListCatRoom; kept: boolean }) {
  return (
    <div
      data-cat-tile
      className={cn("absolute max-h-72 origin-[62%_100%] overflow-hidden rounded-2xl opacity-0 ring-3 ring-cat-wall", kept && "z-10")}
      style={{ left: room.tile.left, width: room.tile.width, bottom: room.height - room.table.top }}
    >
      <ListTile idea={idea} sections={sections} selected={false} onOpen={() => undefined} />
    </div>
  );
}

/** The table, the ideas and the cat going through them; `onSay` gets each thing it says, its verdict last. */
function CatScene({
  room,
  scale,
  deck,
  sections,
  decided,
  hurried,
  paused,
  onSay,
}: {
  room: ListCatRoom;
  scale: number;
  deck: readonly ListIdea[];
  sections: readonly ListSection[];
  decided: boolean;
  hurried: boolean;
  paused: boolean;
  onSay: (text: string) => void;
}) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const player = useRef<ReturnType<typeof playScene> | null>(null);
  const say = useEffectEvent(onSay);
  const count = deck.length;
  const [scene] = useState(() => listCatScene(room, count));
  const rest = Object.fromEntries(Object.entries(scene.cat).map(([part, track]) => [part, trackTransform(track, 0)]));

  useEffect(() => {
    const root = sceneRef.current;
    if (!root) return;
    const { duration, cat, tiles, captions } = scene;
    const play = (element: Element, track: ListCatTrack | undefined) => (track ? [{ element, keyframes: trackKeyframes(track, duration) }] : []);
    const playing = playScene(
      root,
      [
        ...Array.from(root.querySelectorAll<HTMLElement>("[data-cat-part]")).flatMap((element) => play(element, cat[element.dataset.catPart ?? ""])),
        ...Array.from(root.querySelectorAll("[data-cat-tile]")).flatMap((element, index) => play(element, tiles[index])),
      ],
      captions.map(({ at, text }) => ({ at, run: () => say(text) })),
      duration,
    );
    player.current = playing;
    return playing.stop;
  }, [scene]);

  useEffect(() => player.current?.setSpeed(hurried && !decided ? HURRY_RATE : 1), [hurried, decided]);
  useEffect(() => player.current?.setPaused(paused), [paused]);

  return (
    <div style={{ width: room.width * scale, height: room.height * scale }}>
      <div ref={sceneRef} inert className="relative origin-top-left" style={{ width: room.width, height: room.height, transform: `scale(${scale})` }}>
        <div className="absolute rounded-lg bg-cat-table" style={room.table} />
        {room.legs.map((left) => (
          <div key={left} className="absolute bottom-0 bg-cat-table-leg" style={{ left, width: room.table.height, top: room.table.top + room.table.height }} />
        ))}
        {deck.map((idea, index) => (
          <TableTile key={idea.id} idea={idea} sections={sections} room={room} kept={decided && index === count - 1} />
        ))}
        <Cat room={room} rest={rest} />
      </div>
    </div>
  );
}

/** The space the room may fill, followed as the window changes. */
function useSpace(ref: RefObject<HTMLElement | null>) {
  const [space, setSpace] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setSpace({ width: element.clientWidth, height: element.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return space;
}

/** The cat picks: it pushes ideas off the table until one may stay, which can then move on a stage or be opened. */
export function CatRoom({
  lists,
  section,
  sections,
  onOpen,
  onClose,
}: {
  lists: Pick<ReturnType<typeof useListIdeas>, "ideas" | "update">;
  section: string | null;
  sections: readonly ListSection[];
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const cat = useListCat(lists, section, sections);
  const [said, setSaid] = useState<string>(LIST_CAT_GREETING);
  const [hurried, setHurried] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const spaceRef = useRef<HTMLDivElement>(null);
  const space = useSpace(spaceRef);
  const fit = space ? listCatRoom(space.width, space.height) : null;
  const decided = said === LIST_CAT_VERDICT;
  const ask = (wish: ListCatWish) => {
    setSaid(LIST_CAT_GREETING);
    setHurried(false);
    cat.ask(wish);
  };
  return (
    <>
      <header inert={choosing} className="flex shrink-0 items-center gap-2 pt-4 pr-4 pb-2 pl-6 max-md:pt-2 max-md:pl-5">
        <h1 role="status" className="min-w-0 flex-1 text-[clamp(19px,6vw,26px)] leading-8 font-[650] text-foreground">
          {said}
          {decided && cat.title ? <span className="sr-only"> {cat.title}</span> : null}
        </h1>
        <Button variant="ghost" size="icon" aria-label="Send the cat back to sleep" onClick={onClose} className="size-11 rounded-full hover:bg-foreground/10 dark:hover:bg-foreground/10">
          <X aria-hidden className="size-5" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden pb-(--room-foot) [--room-foot:1.5rem] max-md:[--room-foot:max(1.5rem,env(safe-area-inset-bottom))]">
        <div ref={spaceRef} className="mx-6 mb-3 flex min-h-0 flex-1 items-center justify-center max-md:mx-auto max-md:aspect-[358/424] max-md:max-h-[calc(100dvh-276px)] max-md:w-[calc(100%-2rem)] max-md:max-w-[430px] max-md:flex-none">
          {fit ? (
            <CatScene
              key={`${cat.round}:${fit.room.width}`}
              room={fit.room}
              scale={fit.scale}
              deck={cat.deck}
              sections={sections}
              decided={decided}
              hurried={hurried}
              paused={choosing}
              onSay={setSaid}
            />
          ) : null}
        </div>
        <CatChoices cat={cat} open={choosing} onOpenChange={setChoosing} onPick={ask} />
        <div inert={choosing} className="flex h-11 shrink-0 justify-center gap-2.5 px-6 max-md:px-4">
          <Button
            variant="ghost"
            onClick={() => (decided ? ask(cat.wish) : setHurried(true))}
            className="h-11 rounded-full bg-foreground/15 px-5 text-foreground hover:bg-foreground/20 dark:hover:bg-foreground/20"
          >
            {decided ? <RotateCcw aria-hidden /> : null}
            {decided ? "Ask again" : "Hurry up"}
          </Button>
          {decided && cat.move ? (
            <Button
              onClick={() => {
                onClose();
                cat.take(onOpen);
              }}
              className="h-11 rounded-full px-5 shadow-none"
            >
              {cat.move.label}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}
