"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { MOTION_EASING, moveFrom, moveTo, playAfterPaint } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";
import { MAIL_READER_DRAWER_MS } from "./mail-reader-transition";

type DrawerState = { shownKey: string | null; entering: boolean; loaded: boolean };
const NOTHING_SHOWN: DrawerState = { shownKey: null, entering: false, loaded: false };

/** The conversation on screen as `openKey` changes: it shows at once, sliding in over the empty reader but replacing another in place, and a closed one slides off; `loaded` turns true the first time it is `ready`. */
export function useMailReaderDrawer(openKey: string | null, ready: boolean) {
  const [state, setState] = useState<DrawerState>(NOTHING_SHOWN);
  const { shownKey, entering, loaded } = state;

  if (openKey !== null && openKey !== shownKey) {
    setState({ shownKey: openKey, entering: shownKey === null, loaded: ready });
  } else if (openKey !== null && ready && !loaded) {
    setState({ ...state, loaded: true });
  }

  return {
    layers: shownKey === null ? [] : [{ key: shownKey, slideIn: entering, leaving: openKey === null }],
    loaded,
    showEmpty: openKey === null || shownKey === null || entering,
    finishEnter: (key: string) =>
      setState((current) => (current.shownKey === key ? { ...current, entering: false } : current)),
    finishLeave: () => setState(NOTHING_SHOWN),
  };
}

const SHEET_DRAG_START_PX = 6;
const SHEET_DRAG_CLOSE_PX = 110;

/** Lets the phone sheet follow a finger on its handle; letting go far enough down closes it, else it settles back. */
function useSheetDrag(
  layerRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onClose: () => void,
) {
  const close = useEffectEvent(() => onClose());
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || !enabled) return;
    let startY: number | null = null;
    let offset = 0;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-sheet-handle]")) return;
      startY = event.clientY;
      offset = 0;
    };
    const onMove = (event: PointerEvent) => {
      if (startY === null) return;
      const distance = Math.max(0, event.clientY - startY);
      if (offset === 0 && distance < SHEET_DRAG_START_PX) return;
      if (offset === 0) layer.setPointerCapture(event.pointerId);
      offset = distance;
      layer.style.translate = `0 ${distance}px`;
    };
    const onEnd = () => {
      startY = null;
      if (offset === 0) return;
      const released = offset;
      offset = 0;
      // The exit slide adds to this offset, so the sheet leaves from under the finger.
      if (released > SHEET_DRAG_CLOSE_PX) {
        close();
        return;
      }
      layer.style.translate = "";
      moveFrom(layer, { y: released }, { duration: 200, easing: MOTION_EASING.soft });
    };
    layer.addEventListener("pointerdown", onDown);
    layer.addEventListener("pointermove", onMove);
    layer.addEventListener("pointerup", onEnd);
    layer.addEventListener("pointercancel", onEnd);
    return () => {
      layer.removeEventListener("pointerdown", onDown);
      layer.removeEventListener("pointermove", onMove);
      layer.removeEventListener("pointerup", onEnd);
      layer.removeEventListener("pointercancel", onEnd);
    };
  }, [enabled, layerRef]);
}

/** One conversation's surface (beside the list: the canvas its sheets lie on), sliding in when `slideIn`; without children it keeps its last frame, inert. */
export function MailReaderLayer({
  sheet,
  onClose,
  slideIn,
  leaving,
  onEntered,
  onLeft,
  children,
}: {
  /** On phones the conversation rises over the list as a sheet instead of sliding in beside it. */
  sheet: boolean;
  onClose: () => void;
  slideIn: boolean;
  leaving: boolean;
  onEntered: () => void;
  onLeft: () => void;
  children?: ReactNode;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  // The pane stops rendering a conversation once it closes, so its last frame slides off with it.
  const [heldChildren, setHeldChildren] = useState(children);
  if (children !== undefined && children !== heldChildren) setHeldChildren(children);
  const shouldSlideIn = useEffectEvent(() => slideIn);
  const offscreen = useEffectEvent((layer: HTMLElement) =>
    sheet ? { y: layer.offsetHeight } : { x: layer.offsetWidth },
  );
  const entered = useEffectEvent(() => onEntered());
  const left = useEffectEvent(() => onLeft());
  useSheetDrag(layerRef, sheet && !leaving, onClose);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer || !shouldSlideIn()) return;
    const enter = moveFrom(layer, offscreen(layer), {
      duration: MAIL_READER_DRAWER_MS,
      easing: MOTION_EASING.reveal,
    });
    const finish = () => entered();
    if (!enter) {
      finish();
      return;
    }
    enter.addEventListener("finish", finish);
    return () => {
      enter.removeEventListener("finish", finish);
      enter.cancel();
    };
  }, []);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer || !leaving) return;
    const exit = moveTo(layer, offscreen(layer), {
      duration: MAIL_READER_DRAWER_MS,
      easing: MOTION_EASING.reveal,
    });
    const finish = () => left();
    if (!exit) {
      finish();
      return;
    }
    // Closing renders the empty reader underneath, so the slide waits for that paint instead of dropping its first frames.
    playAfterPaint(exit);
    exit.addEventListener("finish", finish);
    return () => {
      exit.removeEventListener("finish", finish);
      exit.cancel();
    };
  }, [leaving]);

  return (
    <div
      ref={layerRef}
      data-mail-reader-content=""
      inert={leaving || children === undefined}
      className={cn(
        "absolute flex flex-col overflow-hidden",
        sheet
          ? "pointer-events-auto inset-x-0 top-[calc(12px+env(safe-area-inset-top))] bottom-0 rounded-t-[30px] bg-card"
          : "inset-0 bg-background",
      )}
    >
      {children ?? heldChildren}
    </div>
  );
}
