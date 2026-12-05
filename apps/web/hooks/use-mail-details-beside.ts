import { useMediaQuery } from "./use-media-query";

/** From here the open mail still holds a 600px newsletter with its details beside it. */
const DETAILS_BESIDE_QUERY = "(min-width: 1400px)";

/** Whether an open mail's details have their own sheet beside it, instead of being part of the mail's. */
export function useMailDetailsBeside(): boolean {
  return useMediaQuery(DETAILS_BESIDE_QUERY);
}
