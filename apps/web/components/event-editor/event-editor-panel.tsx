import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { DRAWER_SLIDE_MS, MOTION_EASING, moveFrom, moveLayout, moveTo, playAfterPaint } from "@workspace/ui/lib/motion";

import { useEffectEvent } from "./use-effect-event";

const OPEN_LAYER_SELECTOR =
  "[data-radix-popper-content-wrapper], [data-slot='dialog-content'][data-state='open']";

const SLIDE = { duration: DRAWER_SLIDE_MS, easing: MOTION_EASING.reveal };

/** The CSS variable that narrows the calendar's content while the panel lies over it. */
const CALENDAR_ROOM = "--calendar-room";

type PanelMotion = { slide: Animation | null; layout: Animation[]; beside: boolean };

function calendarSheet(panel: HTMLElement) {
  return panel.parentElement?.querySelector<HTMLElement>(":scope > [data-slot='calendar-sheet']") ?? null;
}

function restoreFocus(returnFocusRef: RefObject<HTMLElement | null>) {
  const returnFocus = returnFocusRef.current;
  returnFocusRef.current = null;
  if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
}

/** Slides the panel in from the row's edge or back off it; beside a wide calendar it lies over it meanwhile, while the calendar's content glides to the room it ends up with. */
function slidePanel(panel: HTMLElement, entering: boolean, motion: PanelMotion, onLeft: () => void) {
  const sheet = calendarSheet(panel);
  const row = panel.parentElement;
  const distance = panel.offsetWidth + (row ? parseFloat(getComputedStyle(row).columnGap) || 0 : 0);
  // A slide cut short reverses from where the panel is.
  const from = motion.slide ? new DOMMatrixReadOnly(getComputedStyle(panel).transform).m41 : entering ? distance : 0;
  if (!panel.dataset.placement) {
    motion.beside = getComputedStyle(panel).position !== "absolute";
    // Leaving the row, the calendar keeps its narrow layout under the panel, so the glide below starts from it.
    if (sheet && motion.beside && !entering) sheet.style.setProperty(CALENDAR_ROOM, `${distance}px`);
  }
  panel.dataset.placement = "over";
  motion.slide?.cancel();
  if (sheet && motion.beside) {
    const settled = motion.layout;
    motion.layout = moveLayout(
      sheet,
      () => {
        for (const animation of settled) animation.cancel();
        if (entering) sheet.style.setProperty(CALENDAR_ROOM, `${distance}px`);
        else sheet.style.removeProperty(CALENDAR_ROOM);
      },
      SLIDE,
    );
  }
  const slide = entering
    ? moveFrom(panel, { x: from }, SLIDE)
    : moveTo(panel, { x: distance }, { ...SLIDE, from: { x: from } });
  motion.slide = slide;
  // Settled beside the calendar, the panel takes its place in the row and the calendar's own edge meets it.
  const finish = () => {
    if (motion.slide !== slide) return;
    motion.slide = null;
    motion.layout = [];
    if (!entering) {
      onLeft();
      return;
    }
    sheet?.style.removeProperty(CALENDAR_ROOM);
    delete panel.dataset.placement;
  };
  if (!slide) {
    finish();
    return;
  }
  // Closing lays the calendar out again first, so the slide waits for that paint like the opening one does.
  if (!entering) playAfterPaint(slide);
  slide.addEventListener("finish", finish);
}

/** The canvas between the calendar and a panel lying over it, rounding the calendar's corners where they meet. */
function PanelCurtain() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 right-full hidden w-3 bg-background group-data-[placement=over]/panel:block @max-[900px]/calendar:block"
    >
      <CurtainCorner className="top-0" />
      <CurtainCorner className="bottom-0 -scale-y-100" />
    </span>
  );
}

function CurtainCorner({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 22 22"
      className={`absolute right-full size-[var(--radius-sheet)] fill-background ${className}`}
    >
      <path d="M0 0H22V22A22 22 0 0 0 0 0Z" />
    </svg>
  );
}

type EventEditorPanelProps = {
  ariaLabel: string;
  children: ReactNode;
  confirmsDiscard: boolean;
  /** Changes with the opened event, which moves focus into the sheet. */
  contentKey: string;
  keyboardActive: boolean;
  /** The event has closed and the sheet slides off, still showing it. */
  leaving?: boolean;
  onClose: () => void;
  onLeaveThen: (run: () => void) => void;
  onLeft?: () => void;
};

/** The panel while its event is open, and while it slides off after that. */
export function EventEditorPanelLayer({ open, ...panel }: Omit<EventEditorPanelProps, "leaving" | "onLeft"> & { open: boolean }) {
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  return shown ? <EventEditorPanel {...panel} leaving={!open} onLeft={() => setShown(false)} /> : null;
}

/** The sheet beside the calendar; it is not modal, so the grid stays usable while an event is open. */
export function EventEditorPanel({
  ariaLabel,
  children,
  confirmsDiscard,
  contentKey,
  keyboardActive,
  leaving = false,
  onClose,
  onLeaveThen,
  onLeft,
}: EventEditorPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const motionRef = useRef<PanelMotion>({ slide: null, layout: [], beside: false });
  const [heldChildren, setHeldChildren] = useState(children);
  if (!leaving && children !== heldChildren) setHeldChildren(children);
  const close = useEffectEvent(onClose);
  const leaveThen = useEffectEvent(onLeaveThen);
  const left = useEffectEvent(() => onLeft?.());

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (leaving) restoreFocus(returnFocusRef);
    slidePanel(panel, !leaving, motionRef.current, () => left());
  }, [leaving]);

  useLayoutEffect(() => {
    const motion = motionRef.current;
    const panel = panelRef.current;
    const sheet = panel && calendarSheet(panel);
    return () => {
      motion.slide?.cancel();
      for (const animation of motion.layout) animation.cancel();
      motion.slide = null;
      motion.layout = [];
      if (panel) delete panel.dataset.placement;
      sheet?.style.removeProperty(CALENDAR_ROOM);
      restoreFocus(returnFocusRef);
    };
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    const active = document.activeElement;
    if (!panel || panel.contains(active)) return;
    if (active instanceof HTMLElement) returnFocusRef.current = active;
    panel.focus({ preventScroll: true });
  }, [contentKey]);

  useEffect(() => {
    if (!keyboardActive || leaving) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Nested pickers, menus and confirm dialogs dismiss themselves first.
      if (document.querySelector(OPEN_LAYER_SELECTOR)) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [keyboardActive, leaving]);

  // Links elsewhere on the page would drop an unsaved form without asking.
  useEffect(() => {
    if (!confirmsDiscard || leaving) return;
    let leavingPage = false;
    const handleClick = (event: MouseEvent) => {
      if (leavingPage || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const link = target?.closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target === "_blank" || panelRef.current?.contains(link)) return;
      event.preventDefault();
      event.stopPropagation();
      leaveThen(() => {
        leavingPage = true;
        link.click();
      });
    };
    // On window, so it runs before the route transition's own document listener.
    window.addEventListener("click", handleClick, true);
    return () => window.removeEventListener("click", handleClick, true);
  }, [confirmsDiscard, leaving]);

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label={ariaLabel}
      data-slot="event-panel"
      inert={leaving}
      // repo-rules-allow wcag-visible-focus: the panel only takes focus when it opens; its controls carry the focus style.
      className="group/panel relative flex w-[372px] shrink-0 flex-col bg-background outline-none data-[placement=over]:absolute data-[placement=over]:inset-y-0 data-[placement=over]:right-0 data-[placement=over]:z-40 @max-[900px]/calendar:absolute @max-[900px]/calendar:inset-y-0 @max-[900px]/calendar:right-0 @max-[900px]/calendar:z-40"
    >
      <PanelCurtain />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sheet bg-card">
        {leaving ? heldChildren : children}
      </div>
    </aside>
  );
}
