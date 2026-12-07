import { decodeHtmlEntities } from "./html-text";

/** An element of a mail's markup, by its offsets in the source; `contentEnd` is where its own closing tag starts. */
export type HtmlElement = {
  name: string;
  attributes: string;
  start: number;
  contentStart: number;
  contentEnd: number;
  end: number;
  children: HtmlElement[];
  hasText: boolean;
};

export const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
]);

const RAW_TEXT_TAGS = new Set(["iframe", "noembed", "noframes", "noscript", "script", "style", "textarea", "title", "xmp"]);

/** A paragraph left open ends where one of these starts. */
const PARAGRAPH_ENDING_TAGS = new Set([
  "address", "article", "aside", "blockquote", "center", "div", "dl", "fieldset", "footer", "form", "h1", "h2", "h3",
  "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

const TAG_NAME_PATTERN = /<(\/?)([a-z][a-z0-9-]*)/iy;

export const ATTRIBUTE_PATTERN = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** The first attribute named exactly `name`, decoded; `data-src` and friends never count as `src`. */
export function attributeValueOf(attributes: string, name: string): string {
  for (const attribute of attributes.matchAll(ATTRIBUTE_PATTERN)) {
    if ((attribute[1] ?? "").toLowerCase() === name) {
      return decodeHtmlEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
    }
  }
  return "";
}

function hasVisibleText(html: string): boolean {
  return /[^\s ­͏​-‏⁠﻿]/.test(decodeHtmlEntities(html));
}

/** The index of the `>` that ends a tag, past any in its quoted attribute values; -1 when it never ends. */
function tagEndIndex(html: string, from: number): number {
  let quote = "";
  let previous = "";
  for (let index = from; index < html.length; index += 1) {
    const character = html[index] ?? "";
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === ">") {
      return index;
    } else if ((character === '"' || character === "'") && previous === "=") {
      quote = character;
    }
    if (character.trim()) previous = character;
  }
  return -1;
}

/** One forward pass that stops at the first tag or comment left open, so hostile mail stays linear. */
export function readHtmlTree(html: string): HtmlElement {
  const lowerHtml = html.toLowerCase();
  const root: HtmlElement = {
    name: "", attributes: "", start: 0, contentStart: 0, contentEnd: html.length, end: html.length, children: [], hasText: false,
  };
  const open = [root];
  const openNames = new Map<string, number>();
  const current = () => open.at(-1) ?? root;
  const addText = (from: number, to: number) => {
    const parent = current();
    if (!parent.hasText && from < to && hasVisibleText(html.slice(from, to))) parent.hasText = true;
  };
  const closeTop = (contentEnd: number, end: number) => {
    const element = open.pop();
    if (!element) return;
    element.contentEnd = contentEnd;
    element.end = end;
    openNames.set(element.name, (openNames.get(element.name) ?? 1) - 1);
  };

  let textStart = 0;
  let index = html.indexOf("<");
  while (index !== -1) {
    TAG_NAME_PATTERN.lastIndex = index;
    const tag = TAG_NAME_PATTERN.exec(html);
    if (!tag && !/[!?/]/.test(html[index + 1] ?? "")) {
      index = html.indexOf("<", index + 1);
      continue;
    }
    addText(textStart, index);
    const terminator = html.startsWith("<!--", index) ? "-->" : ">";
    const close = tag ? tagEndIndex(html, TAG_NAME_PATTERN.lastIndex) : html.indexOf(terminator, index + 2);
    textStart = close === -1 ? html.length : close + (tag ? 1 : terminator.length);
    if (close === -1) break;

    if (tag) {
      const name = (tag[2] ?? "").toLowerCase();
      if (tag[1]) {
        if ((openNames.get(name) ?? 0) > 0) {
          while (current().name !== name) closeTop(index, index);
          closeTop(index, textStart);
        }
      } else {
        if (PARAGRAPH_ENDING_TAGS.has(name) && current().name === "p") closeTop(index, index);
        const element: HtmlElement = {
          name,
          attributes: html.slice(index + 1 + name.length, close),
          start: index,
          contentStart: textStart,
          contentEnd: textStart,
          end: textStart,
          children: [],
          hasText: false,
        };
        current().children.push(element);
        if (RAW_TEXT_TAGS.has(name)) {
          const rawEnd = lowerHtml.indexOf(`</${name}`, textStart);
          const rawClose = rawEnd === -1 ? -1 : html.indexOf(">", rawEnd);
          element.contentEnd = rawEnd === -1 ? html.length : rawEnd;
          element.end = rawClose === -1 ? html.length : rawClose + 1;
          textStart = element.end;
        } else if (!VOID_TAGS.has(name)) {
          open.push(element);
          openNames.set(name, (openNames.get(name) ?? 0) + 1);
        }
      }
    }
    index = html.indexOf("<", textStart);
  }
  addText(textStart, html.length);
  while (open.length > 1) closeTop(html.length, html.length);
  return root;
}
