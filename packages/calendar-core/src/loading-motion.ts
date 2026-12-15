export const STARLIGHT_CURTAIN_DURATION_MS = 30_000;
export const STARLIGHT_SKY_DRIFT_DURATION_MS = 60_000;
export const STARLIGHT_SKY_PAN = { startX: -0.75, endX: -0.05, width: 1.8 } as const;

/** Subtle visibility levels for the starlight window behind the date on web and native. */
export const STARLIGHT_WINDOW_OPACITY = {
  stroke: 0.3,
  sky: 0.45,
  veil: 0.3,
  curtainOuter: 0.82,
  curtainShoulder: 0.48,
  curtainPeak: 0.3,
  progressSweep: 0.55,
} as const;
