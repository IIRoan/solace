"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { CornerDownLeft, MapPin, Plus, Search, X } from "lucide-react";
import {
  listPlaceFromResult,
  listPlaceFromText,
  listPlaceLabel,
  listPlaceNameParts,
  listPlaceResultDetail,
  listPlaceResultKey,
  type ListPlace,
  type ListPlaceResult,
} from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@workspace/ui/components/ui/dialog";
import { VisuallyHidden } from "@workspace/ui/components/ui/visually-hidden";
import { loopMotion } from "@workspace/ui/lib/motion";
import { cn } from "@workspace/ui/lib/utils";

import { useListPlaceMap, useListPlaceSearch } from "@/hooks/use-lists";

import { PlaceDirections } from "./place-directions";
import { PlaceMap, PlacePreview } from "./place-preview";

type Option = { type: "result"; result: ListPlaceResult } | { type: "typed"; text: string };

const ROW_CLASS = "flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-[10px] px-2.5 py-1.5 text-left transition-colors";
// How long the pointer or arrows rest on a place before the tray shows it, so sweeping down to the tray past other places keeps it.
const REST_MS = 150;

function OptionRow({
  option,
  typed,
  id,
  active,
  onPick,
  onPoint,
}: {
  option: Option;
  typed: string;
  id: string;
  active: boolean;
  onPick: () => void;
  onPoint: () => void;
}) {
  const result = option.type === "result" ? option.result : null;
  const detail = result ? listPlaceResultDetail(result) : "";
  return (
    <button
      type="button"
      role="option"
      id={id}
      aria-selected={active}
      tabIndex={-1}
      onClick={onPick}
      onPointerMove={active ? undefined : onPoint}
      className={cn(ROW_CLASS, active && "bg-hover")}
    >
      {result ? null : (
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <CornerDownLeft className="size-4" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        {result ? (
          <>
            <span className="block truncate text-[14px] text-foreground">
              {listPlaceNameParts(result.name, typed).map((part, index) =>
                part.match ? (
                  <b key={index} className="font-[650]">
                    {part.text}
                  </b>
                ) : (
                  <span key={index}>{part.text}</span>
                ),
              )}
            </span>
            {detail ? <span className="block truncate text-[13px] text-muted-foreground">{detail}</span> : null}
          </>
        ) : (
          <>
            <span className="flex min-w-0 gap-1 text-[14px] text-foreground">
              Use<b className="min-w-0 truncate font-[600]">“{option.type === "typed" ? option.text : ""}”</b>
            </span>
            <span className="block text-[13px] text-muted-foreground">Keep it as typed</span>
          </>
        )}
      </span>
    </button>
  );
}

/** The result the pointer or arrows last rested on; pointing at the typed text leaves it, and it lapses once the results change. */
function useRestedResult(pointed: ListPlaceResult | null, results: ListPlaceResult[]) {
  const [rested, setRested] = useState<ListPlaceResult | null>(null);
  useEffect(() => {
    if (!pointed) return;
    const timer = setTimeout(() => setRested(pointed), REST_MS);
    return () => clearTimeout(timer);
  }, [pointed]);
  return rested && results.includes(rested) ? rested : null;
}

/** The search's magnifier, breathing while Apple Maps is asked. */
function SearchingIcon({ searching }: { searching: boolean }) {
  const iconRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const icon = iconRef.current;
    if (!icon || !searching) return;
    const breathe = loopMotion(icon, [{ opacity: 1 }, { opacity: 0.35 }], { duration: 700, alternate: true });
    return () => breathe?.cancel();
  }, [searching]);
  return (
    <span ref={iconRef} aria-hidden className="text-muted-foreground">
      <Search className="size-[18px]" />
    </span>
  );
}

/** A kept place as a card with its map: clicked to change it, Directions to open it in a maps app, cleared with its X. */
function PlaceCard({ place, label, onChange, onClear }: { place: ListPlace; label: string; onChange: () => void; onClear?: () => void }) {
  const map = useListPlaceMap(place.coordinate ?? null);
  return (
    <div className="flex items-center gap-1 rounded-[14px] bg-muted p-1.5">
      <button
        type="button"
        onClick={onChange}
        aria-label={`Change ${label.toLowerCase()}: ${listPlaceLabel(place)}`}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-[10px] p-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
      >
        {place.coordinate ? (
          <PlaceMap image={map.image} failed={map.failed} label={`Map of ${place.name}`} compact className="size-14 rounded-[10px]" />
        ) : (
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-secondary text-secondary-foreground">
            <MapPin className="size-4" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-[600] text-foreground">{place.name}</span>
          {place.area ? <span className="block truncate text-[13px] text-muted-foreground">{place.area}</span> : null}
        </span>
      </button>
      <PlaceDirections place={place} />
      {onClear ? (
        <button
          type="button"
          aria-label={`Remove ${place.name}`}
          onClick={onClear}
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

/** The search window's body: what is typed, Apple Maps' places for it and, once one is pointed at, a tray with it on the map; Enter keeps the typed text unless a place is pointed at. */
function PlaceSearch({
  label,
  initial,
  inputRef,
  onPick,
  onDone,
}: {
  label: string;
  /** The place being changed, as text to edit or search again. */
  initial: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onPick: (place: ListPlace) => void;
  /** Closes the search without changing anything. */
  onDone: () => void;
}) {
  const [text, setText] = useState(initial);
  const [active, setActive] = useState(-1);
  const listboxId = useId();
  const search = useListPlaceSearch(text);
  const typed = text.trim();
  // The place being changed, left as it was, is never saved again as typed text, which would drop its map.
  const edited = typed !== initial;
  const options: Option[] = search.results.map((result) => ({ type: "result", result }));
  if (typed && edited) options.push({ type: "typed", text: typed });
  const optionId = (index: number) => `${listboxId}-${index}`;
  const pointed = options[active];
  // Nothing is on a map until a place is pointed at.
  const trayResult = useRestedResult(pointed?.type === "result" ? pointed.result : null, search.results);

  useEffect(() => {
    if (active >= 0) document.getElementById(`${listboxId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listboxId]);

  const choose = (option: Option | undefined) => {
    const place = option?.type === "result" ? listPlaceFromResult(option.result) : listPlaceFromText(typed);
    if (place) onPick(place);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length > 0) {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      if (active < 0) setActive(step > 0 ? 0 : options.length - 1);
      else setActive((active + step + options.length) % options.length);
    } else if (event.key === "Enter" && typed) {
      event.preventDefault();
      if (active >= 0 || edited) choose(active >= 0 ? options[active] : undefined);
      else onDone();
    }
  };

  return (
    <>
      <div className="flex h-14 shrink-0 items-center gap-3 px-5">
        <SearchingIcon searching={typed.length > 0 && search.searching} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={typed.length > 0}
          aria-controls={typed ? listboxId : undefined}
          aria-activedescendant={active >= 0 ? optionId(active) : undefined}
          placeholder="Search Apple Maps or type a place"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={402}
          className="h-full min-w-0 flex-1 border-0 bg-transparent text-[17px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
        />
        {text ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label="Clear search"
            className="size-8 rounded-lg text-muted-foreground"
            onClick={() => {
              setText("");
              setActive(-1);
              inputRef.current?.focus();
            }}
          >
            <X aria-hidden className="size-4" />
          </Button>
        ) : (
          <kbd className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground max-md:hidden">esc</kbd>
        )}
      </div>
      <p role="status" className="sr-only">
        {typed ? placeStatus(search) : ""}
      </p>
      {typed ? (
        <div className="flex min-h-0 flex-col gap-2 pb-2">
          <div
            id={listboxId}
            role="listbox"
            aria-label={label}
            className="flex max-h-[min(36dvh,300px)] flex-col gap-1 overflow-y-auto overscroll-contain px-2 [scrollbar-width:thin]"
          >
            {options.map((option, index) => (
              <OptionRow
                key={option.type === "result" ? listPlaceResultKey(option.result) : "typed"}
                option={option}
                typed={typed}
                id={optionId(index)}
                active={active === index}
                onPick={() => choose(option)}
                onPoint={() => setActive(index)}
              />
            ))}
          </div>
          <p className="px-5 text-[12.5px] text-muted-foreground">
            {search.searching && search.results.length === 0 ? "Searching Apple Maps…" : (search.message ?? "Places and maps from Apple Maps")}
          </p>
          {trayResult ? <PlacePreview result={trayResult} near={search.near} onUse={() => onPick(listPlaceFromResult(trayResult))} /> : null}
        </div>
      ) : (
        <p className="px-5 pb-5 text-[13px] text-muted-foreground">Search Apple Maps for a place, or type one of your own.</p>
      )}
    </>
  );
}

/** A place picked in a search window of its own: Add a place opens it and a kept place shows as a card with its map that opens it again, holding that place, to change it. */
export function PlaceField({
  id,
  label,
  place,
  onPick,
  onClear,
}: {
  /** Given to the Add a place button, so a block just added can move focus to it. */
  id?: string;
  label: string;
  /** The place kept, shown as a card; without it the field adds a place each time. */
  place?: ListPlace;
  onPick: (place: ListPlace) => void;
  /** Called when the kept place is removed. */
  onClear?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      {place ? (
        <PlaceCard place={place} label={label} onChange={() => setOpen(true)} onClear={onClear} />
      ) : (
        <Button id={id} type="button" variant="secondary" size="sm" className="self-start" onClick={() => setOpen(true)}>
          <Plus aria-hidden />
          Add a place
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          variant="spotlight"
          showClose={false}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
            inputRef.current?.select();
          }}
          className="flex w-[600px] flex-col overflow-hidden border-border/50 bg-popover p-0 shadow-2xl"
        >
          <VisuallyHidden>
            <DialogTitle>{label}</DialogTitle>
          </VisuallyHidden>
          <PlaceSearch
            label={label}
            initial={place ? listPlaceLabel(place) : ""}
            inputRef={inputRef}
            onDone={() => setOpen(false)}
            onPick={(next) => {
              setOpen(false);
              onPick(next);
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

function placeStatus({ results, searching, message }: ReturnType<typeof useListPlaceSearch>): string {
  if (searching && results.length === 0) return "Searching…";
  if (message) return message;
  return results.length === 1 ? "1 place" : `${results.length} places`;
}
