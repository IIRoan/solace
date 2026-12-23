import { useWindowDimensions } from "react-native";

/** The grids have fixed columns, so their text follows the system size only this far; opening an event shows it at full size. */
export const GRID_TEXT_MAX_SCALE = 1.4;

/** How much rows, chips and columns grow with the system text size, so larger text still fits in them. */
export function useCalendarTextScale(max: number = GRID_TEXT_MAX_SCALE): number {
  const { fontScale } = useWindowDimensions();
  return Math.min(Math.max(fontScale, 1), max);
}
