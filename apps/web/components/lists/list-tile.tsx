"use client";

import { Star } from "lucide-react";
import {
  listCountsEpisodes,
  listSectionOf,
  listGameStore,
  listLinkHost,
  listSourceSummary,
  type ListIdea,
  type ListItemContent,
  type ListSection,
} from "@workspace/calendar-core";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { cn } from "@workspace/ui/lib/utils";



/** An idea's picture, a small WebP data URL sealed with the idea, so next/image has nothing to optimise. */
export function ListPicture({ src, className }: { src: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" className={cn("object-cover", className)} />;
}

export function UnavailableIdea({ className }: { className?: string }) {
  return <span className={className}>This idea can&apos;t be opened on this device.</span>;
}

export function ListRating({ rating, className }: { rating: number; className?: string }) {
  return (
    <span role="img" aria-label={`Rated ${rating} of 5`} className={cn("flex gap-0.5", className)}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star key={star} aria-hidden className={cn("size-3.5", star <= rating ? "fill-current" : "opacity-35")} />
      ))}
    </span>
  );
}

export function ListProgress({ current, total }: { current: number; total?: number }) {
  const ratio = total ? Math.min(current / total, 1) : 0;
  return (
    <span className="flex items-center gap-2 text-[12.5px] tabular-nums">
      {total ? (
        <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10">
          <span className="block h-full origin-left rounded-full bg-current" style={{ transform: `scaleX(${ratio})` }} />
        </span>
      ) : null}
      <span>{total ? `${current}/${total}` : `${current} done`}</span>
    </span>
  );
}

function TileMeta({ children }: { children: React.ReactNode }) {
  return <span className="block truncate text-[12.5px] leading-[18px] opacity-80">{children}</span>;
}

function PosterTile({ content }: { content: ListItemContent }) {
  const summary = listSourceSummary(content);
  const store = content.source ? listGameStore(content.source.url) : null;
  const where = content.kind === "watch" ? content.links.map((link) => link.label).join(" · ") : (store ?? content.platform);
  return (
    <>
      {content.image ? (
        <ListPicture src={content.image} className="mb-2.5 aspect-[4/3] w-full rounded-xl" />
      ) : null}
      <TileTitle content={content} />
      {summary ? <TileMeta>{summary}</TileMeta> : null}
      {where ? <TileMeta>{where}</TileMeta> : null}
    </>
  );
}

function CookTile({ content }: { content: ListItemContent }) {
  const host = content.source ? listLinkHost(content.source.url) : null;
  return (
    <>
      <span className="flex items-center gap-2.5">
        {content.image ? <ListPicture src={content.image} className="size-12 shrink-0 rounded-full" /> : null}
        <TileTitle content={content} />
      </span>
      {host ? <TileMeta>{host}</TileMeta> : null}
    </>
  );
}

function DateTile({ content }: { content: ListItemContent }) {
  return (
    <>
      {content.image ? (
        <ListPicture src={content.image} className="mb-2.5 aspect-[4/3] w-full rounded-xl" />
      ) : null}
      <TileTitle content={content} />
      {content.place ? <TileMeta>{content.place.name}</TileMeta> : null}
      {content.cost ? <TileMeta>{content.cost}</TileMeta> : null}
    </>
  );
}

function TileTitle({ content }: { content: ListItemContent }) {
  return <span className="block min-w-0 text-[14.5px] leading-5 font-[600] [overflow-wrap:anywhere]">{content.title}</span>;
}

function TileBody({ content, label }: { content: ListItemContent; label: string }) {
  const poster = content.kind === "watch" || content.kind === "play";
  const Kind = content.kind === "cook" ? CookTile : poster ? PosterTile : DateTile;
  return (
    <>
      <span className="mb-1 text-[12px] leading-4 font-medium opacity-75">{label}</span>
      <Kind content={content} />
      {content.progress && content.stage !== "done" && listCountsEpisodes(content) ? (
        <span className="mt-2 block">
          <ListProgress current={content.progress.current} total={content.progress.total} />
        </span>
      ) : null}
      {content.stage === "done" && content.rating ? <ListRating rating={content.rating} className="mt-2" /> : null}
    </>
  );
}

/** A scrapbook tile: posters for shows and games, the dish and its site for recipes, the place for dates. */
export function ListTile({
  idea,
  sections,
  selected,
  onOpen,
}: {
  idea: ListIdea;
  sections: readonly ListSection[];
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const content = idea.content;
  const section = content ? listSectionOf(sections, content.kind) : null;
  return (
    <button
      type="button"
      onClick={() => onOpen(idea.id)}
      aria-current={selected ? "true" : undefined}
      data-selected={selected ? "" : undefined}
      className={cn(
        "flex w-full cursor-pointer flex-col rounded-2xl p-3 text-left outline-none transition-[background-color,opacity] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring hover:opacity-90",
        content ? "event-chip" : "bg-muted text-muted-foreground",
      )}
      style={section ? getEventColorStyles(section.color) : undefined}
    >
      {content && section ? (
        <TileBody content={content} label={section.label} />
      ) : (
        <UnavailableIdea className="text-[13px] leading-[18px]" />
      )}
    </button>
  );
}
