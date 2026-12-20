"use client";

import { Minus, Plus } from "lucide-react";
import { listEpisodeProgress, type ListItemContent } from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";

export function EpisodeButtons({ content, onStep }: { content: ListItemContent; onStep: (delta: -1 | 1) => void }) {
  const { canAdd, canRemove } = listEpisodeProgress(content);
  return (
    <div className="flex shrink-0 items-center rounded-xl bg-muted">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-11 touch-manipulation rounded-xl"
        aria-label={`One less episode of ${content.title}`}
        disabled={!canRemove}
        onClick={() => onStep(-1)}
      >
        <Minus aria-hidden />
      </Button>
      <span aria-hidden className="h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-11 touch-manipulation rounded-xl text-accent"
        aria-label={`One more episode of ${content.title}`}
        disabled={!canAdd}
        onClick={() => onStep(1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );
}
