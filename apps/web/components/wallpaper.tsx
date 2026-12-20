import { preload } from "react-dom";
import { wallpaperUrl, wallpaperWidths, type WallpaperName } from "@/lib/wallpapers";

// A hidden panel must have no network fallback, even when the browser eagerly scans its markup.
const transparentPixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

type WallpaperProps = {
  name: WallpaperName;
  layout: "landing" | "mobile" | "desktop" | "public";
  className?: string;
};

// For object-cover the image may be wider than its frame, especially in the 120% tall scrolling panel.
function wallpaperSizes({ name, layout }: WallpaperProps) {
  switch (layout) {
    case "landing":
      return "(min-width: 1152px) 1072px, 100vw";
    case "mobile":
      return "max(100vw, clamp(564px, 103.4svh, 799px))";
    case "desktop":
      return "max(51vw, 235vh)";
    case "public":
      return `max(50vw, (100dvh - 2rem) * 1.2 * ${name === "support" ? 1.7778 : 2.35})`;
  }
}

export function Wallpaper(props: WallpaperProps) {
  const { name, layout, className = "" } = props;
  const srcSet = wallpaperWidths[name].map((width) => `${wallpaperUrl(name, width)} ${width}w`).join(", ");
  const sizes = wallpaperSizes(props);
  const media = layout === "mobile" ? "(width < 64rem)" : "(width >= 64rem)";
  if (layout === "landing") {
    preload(wallpaperUrl("landing", 1080), { as: "image", imageSrcSet: srcSet, imageSizes: sizes });
  }

  return (
    <picture>
      <source media={layout === "landing" ? undefined : media} srcSet={srcSet} sizes={sizes} />
      <img
        src={transparentPixel}
        alt=""
        className={`absolute inset-0 size-full object-cover ${className}`}
        fetchPriority={layout === "public" ? "auto" : "high"}
      />
    </picture>
  );
}
