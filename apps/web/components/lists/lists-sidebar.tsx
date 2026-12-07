"use client";

import { Layers, Plus, type LucideProps } from "lucide-react";
import {
  groupListIdeas,
  listCountsEpisodes,
  listDoingSummary,
  listSectionIcon,
  listSectionOf,
  type ListIdea,
  type ListItemContent,
  type ListSection,
} from "@workspace/calendar-core";
import { getEventColorStyles } from "@workspace/ui/components/calendar";
import { cn } from "@workspace/ui/lib/utils";

import { ListPicture } from "./list-tile";
import { SectionGlyph } from "./section-glyph";

function SectionIcon({ section, ...props }: { section: ListSection | null } & LucideProps) {
  return section ? <SectionGlyph icon={listSectionIcon(section)} {...props} /> : <Layers {...props} />;
}

function KindButton({
  label,
  count,
  section,
  pressed,
  onClick,
}: {
  label: string;
  count: number;
  section: ListSection | null;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="flex h-[60px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl text-[12.5px] text-muted-foreground outline-none transition-colors hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-hover aria-pressed:font-medium aria-pressed:text-foreground"
    >
      <span className="flex items-center gap-1 tabular-nums">
        <SectionIcon
          section={section}
          aria-hidden
          className={cn("size-4", section && "text-[color-mix(in_oklab,var(--event-color)_60%,var(--foreground))]")}
          style={section ? getEventColorStyles(section.color) : undefined}
        />
        {count}
      </span>
      <span className="max-w-full truncate px-0.5">{label}</span>
    </button>
  );
}

/** The section filter: all ideas and each section, with its count. */
export function KindSwitch({
  kind,
  total,
  counts,
  sections,
  onChange,
}: {
  kind: string | null;
  total: number;
  counts: Record<string, number>;
  sections: readonly ListSection[];
  onChange: (kind: string | null) => void;
}) {
  return (
    <div role="group" aria-label="Show ideas" className="mt-4 grid grid-cols-5 gap-1">
      <KindButton label="All" count={total} section={null} pressed={kind === null} onClick={() => onChange(null)} />
      {sections.map((section) => (
        <KindButton
          key={section.id}
          label={section.label}
          count={counts[section.id] ?? 0}
          section={section}
          pressed={kind === section.id}
          onClick={() => onChange(section.id)}
        />
      ))}
    </div>
  );
}

function DoingPicture({ content, section }: { content: ListItemContent; section: ListSection }) {
  const shape = content.kind === "watch" || content.kind === "play" ? "h-[46px] w-[34px] rounded-[7px]" : "size-[38px] rounded-[10px]";
  if (content.image) return <ListPicture src={content.image} className={cn("shrink-0", shape)} />;
  return (
    <span aria-hidden className={cn("event-chip flex shrink-0 items-center justify-center", shape)} style={getEventColorStyles(section.color)}>
      <SectionIcon section={section} className="size-4" />
    </span>
  );
}

function DoingRow({
  idea,
  content,
  section,
  onOpen,
  onStep,
}: {
  idea: ListIdea;
  content: ListItemContent;
  section: ListSection;
  onOpen: (id: string) => void;
  onStep: (idea: ListIdea) => void;
}) {
  const episodes = listCountsEpisodes(content);
  const progress = content.progress;
  const finished = progress?.total !== undefined && progress.current >= progress.total;
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onOpen(idea.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-[11px] p-1.5 text-left outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        <DoingPicture content={content} section={section} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[14px] font-semibold text-foreground">{content.title}</span>
          <span className="truncate text-[12.5px] text-muted-foreground">{listDoingSummary(content, section.label)}</span>
          {episodes && progress?.total ? (
            <span aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
              <span
                className="block h-full origin-left rounded-full bg-foreground"
                style={{ transform: `scaleX(${Math.min(progress.current / progress.total, 1)})` }}
              />
            </span>
          ) : null}
        </span>
      </button>
      {episodes ? (
        <button
          type="button"
          aria-label={`One more episode of ${content.title}`}
          disabled={finished}
          onClick={() => onStep(idea)}
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-muted text-foreground outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-40 max-md:size-11"
        >
          <Plus aria-hidden className="size-4" />
        </button>
      ) : null}
    </li>
  );
}

/** What is in progress, in the board's order; a show can be moved on an episode from here. */
export function DoingList({
  ideas,
  kind,
  sections,
  onOpen,
  onStep,
}: {
  ideas: ListIdea[];
  kind: string | null;
  sections: readonly ListSection[];
  onOpen: (id: string) => void;
  onStep: (idea: ListIdea) => void;
}) {
  const doing = groupListIdeas(ideas, kind, sections).doing;
  return (
    <section aria-labelledby="lists-doing" className="mt-6">
      <h2 id="lists-doing" className="flex items-center gap-2 px-1 text-[12.5px] font-semibold text-muted-foreground">
        Doing <span className="font-normal tabular-nums">{doing.length}</span>
      </h2>
      {doing.length === 0 ? (
        <p className="mt-2 px-1 text-[13.5px] text-muted-foreground">Nothing in progress.</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1">
          {doing.map((idea) =>
            idea.content ? (
              <DoingRow
                key={idea.id}
                idea={idea}
                content={idea.content}
                section={listSectionOf(sections, idea.content.kind)}
                onOpen={onOpen}
                onStep={onStep}
              />
            ) : null,
          )}
        </ul>
      )}
    </section>
  );
}
