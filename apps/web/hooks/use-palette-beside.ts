import { useMediaQuery } from "./use-media-query";

/** From here the palette holds its 400px list and a sheet wide enough for a settings page. */
const PALETTE_BESIDE_QUERY = "(min-width: 1024px)";

/** Whether the command palette shows the highlighted result or page on a sheet beside its list. */
export function usePaletteBeside(): boolean {
  return useMediaQuery(PALETTE_BESIDE_QUERY);
}
