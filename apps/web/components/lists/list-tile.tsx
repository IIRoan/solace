"use client";

import { Star } from "lucide-react";
import {
  LIST_STAGE_LABELS,
  listCountsEpisodes,
  listGameStore,
  listIdeaMention,
  listLinkHost,
  listSectionOf,
  listSourceSummary,
  markListMatches,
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

/** Text with the letters searched for underlined. */
function Marked({ text, query }: { text: string; query: string }) {
  return markListMatches(text, query).map((piece, index) =>
    index % 2 ? (
      <mark key={`${index} ${piece}`} className="bg-transparent text-inherit underline decoration-2 underline-offset-[3px]">
        {piece}
      </mark>
    ) : (
      piece
    ),
  );
}

/** The lines under a tile's title: what a show or game is and where, a recipe's site, or a date's place and cost. */
function tileFacts(content: ListItemContent): string[] {
  const { kind, source, links, platform, place, cost } = content;
  const facts: Record<string, () => (string | null | undefined)[]> = {
    cook: () => [source ? listLinkHost(source.url) : null],
    watch: () => [listSourceSummary(content), links.map((link) => link.label).join(" · ")],
    play: () => [listSourceSummary(content), (source ? listGameStore(source.url) : null) ?? platform],
  };
  const lines = facts[kind]?.() ?? [place?.name, cost];
  return [...new Set(lines)].filter((line): line is string => Boolean(line));
}

function TileHead({ content, query }: { content: ListItemContent; query: string }) {
  const title = (
    <span className="block min-w-24 flex-1 text-[14.5px] leading-5 font-[600] [overflow-wrap:anywhere]">
      <Marked text={content.title} query={query} />
    </span>
  );
  if (content.kind === "cook") {
    return (
      <span className="flex flex-wrap items-center gap-2.5">
        {content.image ? <ListPicture src={content.image} className="size-12 shrink-0 rounded-full" /> : null}
        {title}
      </span>
    );
  }
  return (
    <>
      {content.image ? <ListPicture src={content.image} className="mb-2.5 aspect-[4/3] w-full rounded-xl" /> : null}
      {title}
    </>
  );
}

/** The part of a found idea that holds the words when nothing on its tile does. */
function TileMention({ content, facts, query }: { content: ListItemContent; facts: string[]; query: string }) {
  const mention = listIdeaMention(content, query);
  if (!mention || facts.some((fact) => markListMatches(fact, query).length > 1)) return null;
  return (
    <span className="mt-1 line-clamp-3 text-[12.5px] leading-[18px]">
      {mention.label}: <Marked text={mention.text} query={query} />
    </span>
  );
}

function TileBody({ content, label, query }: { content: ListItemContent; label: string; query: string }) {
  const facts = tileFacts(content);
  return (
    <>
      <span className="mb-1 text-[12px] leading-4 font-medium opacity-75">{query ? `${label} · ${LIST_STAGE_LABELS[content.stage]}` : label}</span>
      <TileHead content={content} query={query} />
      {facts.map((fact) => (
        <TileMeta key={fact}>
          <Marked text={fact} query={query} />
        </TileMeta>
      ))}
      {query ? <TileMention content={content} facts={facts} query={query} /> : null}
      {content.progress && content.stage !== "done" && listCountsEpisodes(content) ? (
        <span className="mt-2 block">
          <ListProgress current={content.progress.current} total={content.progress.total} />
        </span>
      ) : null}
      {content.stage === "done" && content.rating ? <ListRating rating={content.rating} className="mt-2" /> : null}
    </>
  );
}

/** A scrapbook tile: posters for shows and games, the dish and its site for recipes, the place for dates; a search's tile names its stage and marks what matched. */
export function ListTile({
  idea,
  sections,
  selected,
  query = "",
  onOpen,
}: {
  idea: ListIdea;
  sections: readonly ListSection[];
  selected: boolean;
  query?: string;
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
        <TileBody content={content} label={section.label} query={query} />
      ) : (
        <UnavailableIdea className="text-[13px] leading-[18px]" />
      )}
    </button>
  );
}
