import { createContext, useContext } from "react";

/** Set on the sheet beside the palette list; nested once a page there opened another page. */
export const PaletteBesideContext = createContext<{ nested: boolean } | null>(null);

export function usePaletteBesideSheet() {
  return useContext(PaletteBesideContext);
}
