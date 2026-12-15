import {
  STARLIGHT_CURTAIN_DURATION_MS,
  STARLIGHT_SKY_DRIFT_DURATION_MS,
  STARLIGHT_SKY_PAN,
  STARLIGHT_WINDOW_OPACITY,
} from "./loading-motion";

describe("starlight background motion", () => {
  it("moves visibly from the first second while postponing the return", () => {
    const distance = (STARLIGHT_SKY_PAN.endX - STARLIGHT_SKY_PAN.startX) * 360;
    expect(distance / (STARLIGHT_SKY_DRIFT_DURATION_MS / 1000)).toBeGreaterThanOrEqual(4);
    expect(STARLIGHT_SKY_DRIFT_DURATION_MS).toBeGreaterThanOrEqual(60_000);
    expect(STARLIGHT_CURTAIN_DURATION_MS).toBeGreaterThanOrEqual(30_000);
  });

  it("keeps the entire date window covered throughout the extended pan", () => {
    for (const x of [STARLIGHT_SKY_PAN.startX, STARLIGHT_SKY_PAN.endX]) {
      expect(x).toBeLessThan(0);
      expect(x + STARLIGHT_SKY_PAN.width).toBeGreaterThan(1);
    }
  });

  it("keeps the starlight window subtle behind the foreground date", () => {
    const peakVisibility =
      STARLIGHT_WINDOW_OPACITY.sky *
      (1 - STARLIGHT_WINDOW_OPACITY.veil) *
      (1 - STARLIGHT_WINDOW_OPACITY.curtainPeak);
    expect(STARLIGHT_WINDOW_OPACITY.sky).toBeLessThanOrEqual(0.5);
    expect(STARLIGHT_WINDOW_OPACITY.stroke).toBeLessThanOrEqual(0.35);
    expect(peakVisibility).toBeGreaterThan(0.1);
    expect(peakVisibility).toBeLessThanOrEqual(0.25);
  });
});
