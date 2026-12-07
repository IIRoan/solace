"use client";

import { ArrowRightLeft, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import {
  LIST_STAGES,
  LIST_STAGE_LABELS,
  listCountsEpisodes,
  listLinkHost,
  stepListProgress,
  withListStage,
  type ListIdea,
  type ListItemContent,
  type ListStage,
} from "@workspace/calendar-core";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@workspace/ui/components/ui/context-menu";

type Save = (content: ListItemContent) => void;

function isListStage(value: string): value is ListStage {
  return (LIST_STAGES as readonly string[]).includes(value);
}

function IdeaItems({ content, save, onOpen }: { content: ListItemContent; save: Save; onOpen: () => void }) {
  const progress = content.progress;
  const stepping = content.stage === "doing" && listCountsEpisodes(content);
  return (
    <>
      <ContextMenuItem onSelect={onOpen}>
        <Pencil />
        Edit
      </ContextMenuItem>
      <ContextMenuSub>
        <ContextMenuSubTrigger className="gap-2">
          <ArrowRightLeft />
          Move to
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="flex flex-col gap-1">
          <ContextMenuRadioGroup
            value={content.stage}
            onValueChange={(stage) => {
              if (isListStage(stage)) save(withListStage(content, stage));
            }}
            className="flex flex-col gap-1"
          >
            {LIST_STAGES.map((stage) => (
              <ContextMenuRadioItem key={stage} value={stage}>
                {LIST_STAGE_LABELS[stage]}
              </ContextMenuRadioItem>
            ))}
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      {stepping ? (
        <ContextMenuItem
          disabled={progress?.total !== undefined && progress.current >= progress.total}
          onSelect={() => save(stepListProgress(content, 1))}
        >
          <Plus />
          One more episode
        </ContextMenuItem>
      ) : null}
      {content.source ? (
        <ContextMenuItem asChild>
          <a href={content.source.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            Open {content.source.site ?? listLinkHost(content.source.url) ?? "link"}
          </a>
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
    </>
  );
}

/** The right-click menu of a board tile: edit, move, step an episode, open its page and delete. */
export function ListTileMenu({
  idea,
  save,
  onOpen,
  onDelete,
  children,
}: {
  idea: ListIdea;
  save: Save;
  onOpen: (id: string) => void;
  onDelete: (idea: ListIdea) => void;
  children: React.ReactNode;
}) {
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="flex min-w-48 flex-col gap-1">
        {idea.content ? <IdeaItems content={idea.content} save={save} onOpen={() => onOpen(idea.id)} /> : null}
        <ContextMenuItem variant="destructive" onSelect={() => onDelete(idea)}>
          <Trash2 />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
