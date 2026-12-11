"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Check, MapPin } from "lucide-react";
import { listPlaceDistanceLabel, listPlaceFromResult, listPlaceMapCentre, type ListPlaceResult } from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { MOTION_EASING, loopMotion, revealSequence, slideFadeIn } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

import { useListPlaceMap } from "@/hooks/use-lists";

import { PlaceDirections } from "./place-directions";

/** The place the search window's results point at, in a tray under them: Apple's map beside what is known of it, and Use or Directions. */
export function PlacePreview({ result, near, onUse }: { result: ListPlaceResult; near: string | null; onUse: () => void }) {
  const map = useListPlaceMap(result);
  const trayRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const identity = `${listPlaceMapCentre(result)}\n${result.name}`;

  useLayoutEffect(() => {
    const tray = trayRef.current;
    if (!tray) return;
    const rise = slideFadeIn(tray, { y: -6 }, { duration: 220, easing: MOTION_EASING.soft });
    return () => rise?.cancel();
  }, []);

  // Each place the results point at lifts its facts in once painted, so moving through them reads as one tray changing.
  useLayoutEffect(() => {
    const details = detailsRef.current;
    if (!details) return;
    return revealSequence(details, [
      { selector: "[data-reveal]", offset: { y: 4 }, duration: 200, stagger: 35, easing: MOTION_EASING.soft },
    ]);
  }, [identity]);

  const distance = result.distanceKm == null ? null : `${listPlaceDistanceLabel(result.distanceKm)}${near ? ` from ${near}` : ""}`;
  const facts = [result.category, distance].filter(Boolean).join(" · ");
  return (
    <div ref={trayRef} className="flex gap-4 px-3 max-sm:flex-col max-sm:gap-2.5">
      <PlaceMap
        image={map.image}
        failed={map.failed}
        label={`Map of ${result.name}`}
        className="aspect-[5/3] w-[200px] rounded-[12px] max-sm:aspect-[5/2] max-sm:w-full"
      />
      <div ref={detailsRef} className="flex min-w-0 flex-1 flex-col py-1 max-sm:px-1">
        <p data-reveal className="truncate text-[15px] font-[650] text-foreground">
          {result.name}
        </p>
        {result.address ? (
          <p data-reveal className="truncate text-[13px] text-muted-foreground">
            {result.address}
          </p>
        ) : null}
        {facts ? (
          <p data-reveal className="truncate text-[13px] text-muted-foreground">
            {facts}
          </p>
        ) : null}
        <div data-reveal className="mt-auto flex flex-wrap gap-2 pt-3">
          <Button type="button" size="sm" tabIndex={-1} onClick={onUse} aria-label={`Use ${result.name}`}>
            <Check aria-hidden />
            Use
          </Button>
          <PlaceDirections place={listPlaceFromResult(result)} tabIndex={-1} />
        </div>
      </div>
    </div>
  );
}

/** Apple's map centred on the place; each new map fades in over the last once painted. */
export function PlaceMap({
  image,
  failed,
  label,
  className,
  compact = false,
}: {
  image: string | null;
  failed: boolean;
  label: string;
  className?: string;
  /** A thumbnail: a smaller waiting pin and no note when there is no map. */
  compact?: boolean;
}) {
  // The map on screen, kept under the next one until that has faded in, so switching places never flashes the empty frame.
  const [shown, setShown] = useState<string | null>(null);
  // Until the place now named has its own map, the last one stays dimmed, so a map never passes for the wrong place.
  const stale = shown !== null && shown !== image;
  const layers = failed ? [] : [shown, image].filter((source, index, all): source is string => source !== null && all.indexOf(source) === index);
  return (
    <div role="img" aria-label={label} className={cn("relative shrink-0 overflow-hidden bg-muted", className)}>
      {layers.map((source) => (
        <MapLayer key={source} source={source} fresh={source !== shown} dim={stale && source === shown} onShown={() => setShown(source)} />
      ))}
      {shown && !stale && !failed ? null : <MapWaiting failed={failed} compact={compact} />}
    </div>
  );
}

function MapLayer({ source, fresh, dim, onShown }: { source: string; fresh: boolean; dim: boolean; onShown: () => void }) {
  const reveal = (element: HTMLImageElement) => {
    const fade = slideFadeIn(element, { scale: 1.02 }, { duration: 280, easing: MOTION_EASING.soft });
    if (!fade) {
      element.style.removeProperty("opacity");
      onShown();
      return;
    }
    fade.finished.then(onShown, () => undefined);
  };
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a data: URL the API re-encoded, which next/image cannot optimise.
    <img
      src={source}
      alt=""
      draggable={false}
      style={fresh ? { opacity: 0 } : undefined}
      onLoad={fresh ? (event) => reveal(event.currentTarget) : undefined}
      className={cn("absolute inset-0 size-full object-cover transition-opacity duration-150", dim && "opacity-40")}
    />
  );
}

/** What the frame shows while its map loads: a pin breathing, or a short note when there is none. */
function MapWaiting({ failed, compact }: { failed: boolean; compact: boolean }) {
  const pinRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const pin = pinRef.current;
    if (!pin || failed) return;
    const breathe = loopMotion(pin, [{ opacity: 0.3 }, { opacity: 0.75 }], { duration: 900, alternate: true });
    return () => breathe?.cancel();
  }, [failed]);
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground">
      <span ref={pinRef} aria-hidden className="opacity-60">
        <MapPin className={compact ? "size-5" : "size-6"} />
      </span>
      {failed && !compact ? <span className="text-[12.5px]">No map for this place right now</span> : null}
    </span>
  );
}
