import {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  type SharedValue,
  withTiming,
} from "react-native-reanimated";

/** Shared duration of the header and bottom bar selection chrome. */
export const MAIL_SELECT_CHROME_MS = 420;

const MAIL_SELECT_EASING = Easing.bezier(0.22, 1, 0.36, 1);

const MAIL_SELECT_EXIT_EASING = Easing.bezier(0.4, 0, 0.2, 1);

export function runSelectionTransition(
  progress: SharedValue<number>,
  active: boolean,
) {
  cancelAnimation(progress);
  progress.value = withTiming(active ? 1 : 0, {
    duration: active ? MAIL_SELECT_CHROME_MS : 360,
    easing: active ? MAIL_SELECT_EASING : MAIL_SELECT_EXIT_EASING,
  });
}

/** Checkbox toggle — soft spring, separate from chrome. */
export const MAIL_SELECT_CHECK_SPRING = {
  damping: 32,
  stiffness: 280,
  mass: 0.7,
  overshootClamping: true,
} as const;

/** Opacity of the chrome that selection replaces. */
export function idleChromeOpacity(p: number): number {
  "worklet";
  return interpolate(p, [0, 0.55, 1], [1, 0.15, 0], Extrapolation.CLAMP);
}

export function selectionChromeOpacity(p: number): number {
  "worklet";
  return interpolate(p, [0, 0.45, 1], [0, 0.85, 1], Extrapolation.CLAMP);
}
