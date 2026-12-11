"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import {
  LIST_STAGES,
  getErrorMessage,
  listShownStages,
  listStageHidden,
  listStageVisibility,
  type ListHideableStage,
  type ListStage,
} from "@workspace/calendar-core";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { toast } from "@workspace/ui/lib/toast";

import { useListsPreferences } from "@/hooks/use-lists";

const TRACKS = { idea: "minmax(280px,1.5fr)", stage: "minmax(150px,1fr)", rail: "44px" };
const MOVING = "[data-stage] > h2, [data-stage] > p, [data-idea-id], [data-stage-rail], [data-stage-toggle]";
// Set on <html> for the length of a fold, so globals.css styles only this view transition.
const MOTION_ATTRIBUTE = "data-lists-motion";

/** A column, or the hidden stages beside each other sharing one rail column, stacked. */
export type BoardSlot = { stage: ListStage } | { rails: ListHideableStage[] };

function isHideable(stage: ListStage): stage is ListHideableStage {
  return stage === "hold" || stage === "done";
}

function boardSlots(shown: readonly ListStage[]): BoardSlot[] {
  const slots: BoardSlot[] = [];
  for (const stage of LIST_STAGES) {
    const last = slots.at(-1);
    if (shown.includes(stage) || !isHideable(stage)) slots.push({ stage });
    else if (last && "rails" in last) last.rails.push(stage);
    else slots.push({ rails: [stage] });
  }
  return slots;
}

function transitionName(element: HTMLElement) {
  const { ideaId, stageRail, stageToggle } = element.dataset;
  if (ideaId) return `lists-idea-${ideaId}`;
  if (stageRail) return `lists-rail-${stageRail}`;
  if (stageToggle) return `lists-toggle-${stageToggle}`;
  const stage = element.parentElement?.dataset.stage;
  return stage ? `lists-${element.localName}-${stage}` : "none";
}

/** Names what the board shows whole; a tile cut off by the scroll edge stays unnamed and just swaps, since view transitions ignore that clip. */
function nameMoving(root: HTMLElement, scroller: HTMLElement | null) {
  const view = scroller?.getBoundingClientRect();
  for (const element of root.querySelectorAll<HTMLElement>(MOVING)) {
    const rect = element.getBoundingClientRect();
    const whole = !view || !scroller?.contains(element) || (rect.top >= view.top && rect.bottom <= view.bottom && rect.left >= view.left && rect.right <= view.right);
    element.style.viewTransitionName = whole ? transitionName(element) : "none";
  }
}

function clearNames(root: HTMLElement) {
  for (const element of root.querySelectorAll<HTMLElement>(MOVING)) element.style.removeProperty("view-transition-name");
}

/** Done and On hold hidden from the header fold to a narrow rail in their place, like a collapsed list, and the other columns grow into the room. */
export function useStageRails(rootRef: RefObject<HTMLElement | null>, boardRef: RefObject<HTMLDivElement | null>) {
  const { preferences, save } = useListsPreferences();
  const reducedMotion = usePrefersReducedMotion();
  const shown = listShownStages(preferences);
  const committed = useRef<(() => void) | null>(null);
  const running = useRef<ViewTransition | null>(null);
  useLayoutEffect(() => {
    const done = committed.current;
    committed.current = null;
    done?.();
  }, [shown.length]);

  const toggle = (stage: ListHideableStage) => {
    const hide = !listStageHidden(preferences, stage);
    const apply = () => {
      save(listStageVisibility(stage, hide)).catch((error: unknown) => {
        committed.current?.();
        toast.error(getErrorMessage(error, "Lists settings could not be saved."));
      });
    };
    const root = rootRef.current;
    const scroller = boardRef.current?.parentElement ?? null;
    if (!root || reducedMotion || typeof document.startViewTransition !== "function") {
      apply();
      return;
    }
    nameMoving(root, scroller);
    document.documentElement.setAttribute(MOTION_ATTRIBUTE, "");
    const transition = document.startViewTransition(
      () =>
        new Promise<void>((resolve) => {
          committed.current = () => {
            committed.current = null;
            nameMoving(root, scroller);
            resolve();
          };
          apply();
        }),
    );
    running.current = transition;
    transition.finished
      .catch(() => undefined)
      .finally(() => {
        if (running.current !== transition) return;
        running.current = null;
        clearNames(root);
        document.documentElement.removeAttribute(MOTION_ATTRIBUTE);
      });
  };

  const slots = boardSlots(shown);
  return {
    hidden: (stage: ListStage) => listStageHidden(preferences, stage),
    shown,
    slots,
    columns: slots.map((slot) => ("rails" in slot ? TRACKS.rail : slot.stage === "idea" ? TRACKS.idea : TRACKS.stage)).join(" "),
    toggle,
  };
}
