import { useGridLineHeightScale } from "./use-calendar-text-scale";

const mockPlatform = { OS: "android" };
let mockFontScale = 1;
jest.mock("react-native", () => ({
  get Platform() {
    return mockPlatform;
  },
  useWindowDimensions: () => ({ fontScale: mockFontScale }),
}));

it.each([
  // Android draws a 12 point line at 24 with text twice as large, while the text stops at 1.4 times its size.
  ["android", 2, 0.7],
  ["android", 1.3, 1],
  ["android", 0.85, 1],
  ["ios", 2, 1],
])("on %s at text size %d a grid line height is multiplied by %d", (os, fontScale, expected) => {
  mockPlatform.OS = os;
  mockFontScale = fontScale;
  expect(useGridLineHeightScale()).toBeCloseTo(expected);
});
