import {
  nativeDarkTheme,
  nativeLightTheme,
  nativeMailDarkTheme,
  nativeMailLightTheme,
} from "@workspace/design-tokens";
import { createAuthScreenStyles } from "./auth-screen-styles";

jest.mock("react-native", () => ({ StyleSheet: { create: (styles: object) => styles } }));

const channels = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
function luminance(rgb: number[]) {
  const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

it.each([
  ["Calendar light", nativeLightTheme],
  ["Calendar dark", nativeDarkTheme],
  ["Mail light", nativeMailLightTheme],
  ["Mail dark", nativeMailDarkTheme],
])("keeps the sign-in error readable on its own tint in %s", (_name, theme) => {
  const styles = createAuthScreenStyles(theme);
  const tint = styles.serverErrorContainer.backgroundColor;
  const alpha = parseInt(tint.slice(7), 16) / 255;
  const under = channels(styles.flex.backgroundColor);
  const surface = channels(tint).map((value, index) => value * alpha + (under[index] ?? 0) * (1 - alpha));
  const [lighter = 0, darker = 0] = [luminance(channels(styles.serverErrorText.color)), luminance(surface)].sort((a, b) => b - a);
  expect((lighter + 0.05) / (darker + 0.05)).toBeGreaterThanOrEqual(4.5);
});
