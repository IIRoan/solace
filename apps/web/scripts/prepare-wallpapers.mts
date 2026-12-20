import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { wallpaperWidths, wallpaperUrl, type WallpaperName } from "../lib/wallpapers";

const root = join(import.meta.dirname, "..");
const output = join(root, "public");
const dev = process.argv.includes("--dev");
mkdirSync(join(output, "wallpapers"), { recursive: true });

const names = Object.keys(wallpaperWidths) as WallpaperName[];
const variants = names.flatMap((name) => wallpaperWidths[name].map((width) => ({ name, width })));

// Decode one large JPEG at a time to bound memory on the build worker.
await Array.fromAsync(variants, async ({ name, width }) => {
  const source = join(root, "wallpapers", `${name}.jpg`);
  const target = join(output, wallpaperUrl(name, width));
  if (dev) {
    const existing = statSync(target, { throwIfNoEntry: false });
    if (existing && existing.mtimeMs >= statSync(source).mtimeMs) return;
  }
  await sharp(source).resize(width).webp({ quality: name === "landing" ? 75 : 85 }).toFile(target);
});
