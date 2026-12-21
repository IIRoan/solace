import { join } from "node:path";
import sharp from "sharp";
import * as icons from "simple-icons";
import { senderLogoBrands } from "../packages/calendar-client/src/sender-logo-domains";

const root = join(import.meta.dir, "..");
const bySlug = new Map(Object.values(icons).map((icon) => [icon.slug, icon]));
const size = 96;

// Use the higher-contrast black or white silhouette on each brand's own background.
function ink(hex: string): string {
  const linear = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4);
  return luminance > 0.179 ? "black" : "white";
}

function artwork(brand: string) {
  if (brand === "solace") return sharp(join(root, "apps/web/public/favicon-192x192.png"));
  const icon = bySlug.get(brand);
  if (!icon) throw new Error(`Missing Simple Icons artwork for ${brand}`);
  if (icon.license && icon.license.type !== "CC0-1.0") {
    throw new Error(`Review ${brand} artwork license before including it`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="-6 -6 36 36">
    <rect x="-6" y="-6" width="36" height="36" fill="#${icon.hex}"/>
    <path d="${icon.path}" fill="${ink(icon.hex)}"/>
  </svg>`;
  return sharp(Buffer.from(svg));
}

const logos: Record<string, string> = {};
for (const brand of new Set(senderLogoBrands.values())) {
  const image = await artwork(brand).resize(size, size).webp({ lossless: true }).toBuffer();
  logos[brand] = `data:image/webp;base64,${image.toString("base64")}`;
}
await Bun.write(join(root, "packages/calendar-client/src/sender-logos.json"), JSON.stringify(logos, null, 2) + "\n");
