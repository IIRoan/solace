import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import { Check, Loader2 } from "lucide-react";

import type { EventEditorInvitationResponseStatus } from "./types";

const ANSWERS = [
  ["accepted", "Going"],
  ["tentative", "Maybe"],
  ["declined", "No"],
] as const;

export function EventInvitationAnswer({
  className,
  pending,
  status,
  onRespond,
}: {
  className?: string;
  pending: EventEditorInvitationResponseStatus | null;
  status: EventEditorInvitationResponseStatus | null;
  onRespond: (status: EventEditorInvitationResponseStatus) => void;
}) {
  return (
    <div role="group" aria-label="Your answer" className={cn("grid grid-cols-3 gap-1.5", className)}>
      {ANSWERS.map(([answer, label]) => {
        const selected = status === answer;
        return (
          <Button
            key={answer}
            variant="secondary"
            aria-pressed={selected}
            disabled={pending !== null}
            onClick={() => onRespond(answer)}
            className={cn(
              "h-10 rounded-[10px] bg-foreground/[0.07] text-[14.5px] text-foreground hover:bg-foreground/[0.12] max-md:h-[46px] max-md:text-base",
              selected &&
                "bg-foreground font-semibold text-background hover:bg-foreground hover:text-background",
            )}
          >
            {pending === answer ? (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            ) : selected ? (
              <Check aria-hidden className="size-4" />
            ) : null}
            {label}
          </Button>
        );
      })}
    </div>
  );
}
