// The wide originals need 2538 pixels across to cover a 1080px-tall panel without upscaling.
const panelWidths = [1692, 2538, 3384, 4230, 5640];

export const wallpaperWidths = {
  landing: [640, 1080, 1280, 2160, 3240],
  ruins: panelWidths,
  meadow: [800, 1200, ...panelWidths],
  forest: panelWidths,
  overgrown: panelWidths,
  support: [1280, 1920, 2560, 3200, 3840],
};

export type WallpaperName = keyof typeof wallpaperWidths;

export function wallpaperUrl(name: WallpaperName, width: number) {
  return `/wallpapers/${name}-${width}.webp`;
}
