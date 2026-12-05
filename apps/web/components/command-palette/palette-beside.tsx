"use client";

import type { ReactNode, Ref } from "react";
import { PaletteBesideContext } from "./palette-beside-context";
import { TransitionContainer } from "./transition-container";

/** The list on the canvas and, beside it, the sheet that shows what the list has highlighted. */
export function PaletteBesidePanes({
  list,
  detail,
  detailKey,
  nested,
  detailRef,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailKey: string;
  nested: boolean;
  detailRef: Ref<HTMLElement>;
}) {
  return (
    <>
      <div className="flex min-h-0 flex-col">{list}</div>
      <section
        ref={detailRef}
        tabIndex={-1}
        aria-label="Details"
        data-palette-detail
        className="flex min-h-0 flex-col overflow-hidden rounded-sheet bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring [--palette-view-height:100%] [--palette-view-max-height:100%]"
      >
        <PaletteBesideContext.Provider value={{ nested }}>
          <TransitionContainer viewKey={detailKey} navigationDepth={nested ? 1 : 0} fill>
            {detail}
          </TransitionContainer>
        </PaletteBesideContext.Provider>
      </section>
    </>
  );
}
