const LAYOUT_HINT = /position|margin|text-indent|white-space|vh|vmin|vmax/i;
const VIEWPORT_LENGTH = /\b[\d.]+[dsl]?v(?:h|b|min|max)\b/i;
const STYLESHEET_POSITION = /position\s*:\s*(?:fixed|sticky)/gi;
const STYLESHEET_VIEWPORT_HEIGHT = /((?:min-|max-)?height\s*:\s*)[\d.]+[dsl]?v(?:h|b|min|max)\b/gi;

/** Keeps a declaration from escaping or covering the reader: pinned boxes, pulled-out margins and viewport heights. */
function fixDeclaration(style: CSSStyleDeclaration, property: string): void {
  const value = style.getPropertyValue(property).trim().toLowerCase();
  if (property === "position" && (value === "fixed" || value === "sticky")) {
    style.setProperty("position", "static");
  } else if ((property.startsWith("margin") || property === "text-indent") && value.startsWith("-")) {
    style.setProperty(property, "0");
  } else if (property === "white-space" && value === "pre") {
    style.setProperty("white-space", "pre-wrap");
  } else if (/^(?:min-|max-)?height$/.test(property) && VIEWPORT_LENGTH.test(value)) {
    style.setProperty(property, property === "max-height" ? "none" : "auto");
  }
}

/** Layout fixes in the spirit of Proton's renderer, applied to style attributes and the mail's stylesheets. */
export function fixMailLayout(root: Element): void {
  for (const element of root.querySelectorAll<HTMLElement>("[style]")) {
    if (!LAYOUT_HINT.test(element.getAttribute("style") ?? "")) continue;
    const { style } = element;
    for (const property of Array.from(style)) fixDeclaration(style, property);
  }
  for (const sheet of root.querySelectorAll("style")) {
    const css = sheet.textContent ?? "";
    if (!LAYOUT_HINT.test(css)) continue;
    sheet.textContent = css.replace(STYLESHEET_POSITION, "position:static").replace(STYLESHEET_VIEWPORT_HEIGHT, "$1auto");
  }
}
