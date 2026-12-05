import { describe, expect, it } from "@jest/globals";

import {
  getColorSwatchBorderValue,
  getColorSwatchValue,
  getEventColorStyles,
  resolveEventColorValue,
  resolveInlineColorValue,
} from "./color-utils";

describe("resolveInlineColorValue", () => {
  it("maps blue to the shared sky token", () => {
    expect(resolveInlineColorValue("blue")).toBe("var(--event-sky)");
  });

  it("returns named colors from the shared event token map", () => {
    expect(resolveInlineColorValue("red")).toBe("var(--event-red)");
    expect(resolveInlineColorValue("teal")).toBe("var(--event-teal)");
  });

  it("passes hex colors through unchanged", () => {
    expect(resolveInlineColorValue("#ff00aa")).toBe("#ff00aa");
  });

  it("falls back to the default event color when color is missing", () => {
    expect(resolveInlineColorValue()).toBe("var(--event-default)");
  });

  it("falls back to the default event color when color is empty", () => {
    expect(resolveInlineColorValue("")).toBe("var(--event-default)");
  });

  it("falls back to the default token for unknown named colors", () => {
    expect(resolveInlineColorValue("chartreuse")).toBe("var(--event-default)");
  });
});

describe("inline color aliases", () => {
  it("keeps swatches and event dots on the same resolver", () => {
    expect(getColorSwatchValue("blue")).toBe(resolveInlineColorValue("blue"));
    expect(resolveEventColorValue("red")).toBe(resolveInlineColorValue("red"));
  });
});

describe("getColorSwatchBorderValue", () => {
  it("pulls the color toward the text so the outline keeps 3:1", () => {
    expect(getColorSwatchBorderValue("blue")).toBe(
      "color-mix(in oklab, var(--event-sky) 40%, var(--foreground))",
    );
    expect(getColorSwatchBorderValue("#ffff00")).toBe(
      "color-mix(in oklab, #ffff00 40%, var(--foreground))",
    );
  });
});

describe("getEventColorStyles", () => {
  it.each([
    ["blue", "var(--event-sky)"],
    ["sky", "var(--event-sky)"],
    ["violet", "var(--event-violet)"],
    ["emerald", "var(--event-emerald)"],
    ["teal", "var(--event-teal)"],
    [undefined, "var(--event-default)"],
    ["", "var(--event-default)"],
    ["chartreuse", "var(--event-default)"],
    ["#ff00aa", "#ff00aa"],
  ])("gives the event block the base color of %p", (color, expected) => {
    expect(getEventColorStyles(color)).toEqual({ "--event-color": expected });
  });
});
