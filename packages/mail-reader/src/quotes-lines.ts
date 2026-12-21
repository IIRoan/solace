// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.
import { following, hasVisibleText, isElement, isMarked, isSkipped, isText, LINE_BLOCK_TAGS, nearest } from "./quotes-dom";
import {
  endsWithAttributionVerb,
  isAttributionText,
  isForwardMarker,
  isHeaderBlock,
  isLocalizedOriginal,
  isMarkerText,
  isQuotedLine,
  isSeparatorText,
  wrapsIntoAttribution,
  type QuoteText,
} from "./quotes-text";

const MAX_LINE = 1000;

export type QuoteLine = { first: Node; last: Node; text: string; block: Node | null };
export type QuoteStart = { start: number; bodyFrom: number };
export type QuoteEnd = { end: number; toEnd: boolean };

/** Splits a subtree into visual lines; an already-marked quote becomes one line that reads as quoted. */
export function collectLines(root: Node, lineEnds: ReadonlySet<Node>, maxNodes = Number.POSITIVE_INFINITY): QuoteLine[] {
  const lines: QuoteLine[] = [];
  const blocks = new Map<Node, Node>();
  let current: QuoteLine | null = null;
  const flush = () => {
    if (!current) return;
    current.text = current.text.trim();
    lines.push(current);
    current = null;
  };
  let visits = 0;
  let node = following(root, root, true);
  while (node && visits++ < maxNodes) {
    if (isElement(node)) {
      if (isMarked(node) || isSkipped(node)) {
        flush();
        if (isMarked(node)) lines.push({ first: node, last: node, text: ">", block: null });
        node = following(node, root, false);
        continue;
      }
      if (node.tagName === "BR" || LINE_BLOCK_TAGS.has(node.tagName)) flush();
    } else if (isText(node)) {
      const block = nearest(node.parentNode, root, blocks, (el) => (LINE_BLOCK_TAGS.has(el.tagName) ? el : undefined), root);
      if (current && current.block !== block) flush();
      if (current) {
        current.last = node;
        if (current.text.length < MAX_LINE) current.text += node.data.slice(0, MAX_LINE);
      } else if (hasVisibleText(node.data)) {
        current = { first: node, last: node, text: node.data.slice(0, MAX_LINE), block };
      }
      if (lineEnds.has(node)) flush();
    }
    node = following(node, root, true);
  }
  flush();
  return lines;
}

function withSeparator(lines: QuoteText[], start: number, bodyFrom: number): QuoteStart {
  const previous = lines[start - 1];
  return previous && isSeparatorText(previous.text) ? { start: start - 1, bodyFrom } : { start, bodyFrom };
}

export function findQuoteStart(lines: QuoteText[]): QuoteStart | null {
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    if (!text || isQuotedLine(text)) continue;
    if (isAttributionText(text)) return withSeparator(lines, i, i + 1);
    if (wrapsIntoAttribution(text, lines[i + 1]?.text)) return withSeparator(lines, i, i + 2);
    if (isLocalizedOriginal(text)) return { start: i, bodyFrom: i + 1 };
    if (isForwardMarker(lines, i)) return withSeparator(lines, i, i + 1);
    if (isHeaderBlock(lines, i)) return withSeparator(lines, i, lines.length);
  }
  return null;
}

/** A run of quoted lines closing the mail, with the attribution above it; marks alone add nothing new. */
export function findTrailingQuote(lines: QuoteLine[]): QuoteStart | null {
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].text) last--;
  if (last < 0 || !isQuotedLine(lines[last].text)) return null;
  let first = last;
  while (first > 0 && (!lines[first - 1].text || isQuotedLine(lines[first - 1].text))) first--;
  while (!lines[first].text) first++;
  let intro = first - 1;
  while (intro >= 0 && !lines[intro].text) intro--;
  if (intro >= 0 && endsWithAttributionVerb(lines[intro].text)) return { start: intro, bodyFrom: first };
  const hasPlainQuote = lines.slice(first, last + 1).some((line) => line.text && !isMarked(line.first));
  return hasPlainQuote ? { start: first, bodyFrom: first } : null;
}

/** Where a quote ends; null for inline replies, whose quoted lines keep returning after reply text. */
export function resolveQuoteEnd(lines: QuoteText[], bodyFrom: number): QuoteEnd | null {
  const toEnd: QuoteEnd = { end: lines.length - 1, toEnd: true };
  let first = bodyFrom;
  while (first < lines.length && !lines[first].text) first++;
  if (first >= lines.length || !isQuotedLine(lines[first].text)) return toEnd;
  let lastQuoted = first;
  for (let k = first + 1; k < lines.length; k++) {
    const text = lines[k].text;
    if (!text) continue;
    if (isQuotedLine(text)) {
      lastQuoted = k;
      continue;
    }
    for (let rest = k + 1; rest < lines.length; rest++) {
      if (isQuotedLine(lines[rest].text)) return null;
    }
    return { end: lastQuoted, toEnd: false };
  }
  return toEnd;
}

export function includeOriginalHeaderLine(lines: QuoteText[], start: number): number {
  let index = start - 1;
  while (index >= 0 && !lines[index].text) index--;
  return index >= 0 && isMarkerText(lines[index].text) ? index : start;
}
