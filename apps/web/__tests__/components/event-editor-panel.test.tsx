/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { EventEditorPanel, EventEditorPanelLayer } from "../../components/event-editor/event-editor-panel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onClose = jest.fn();
const onLeaveThen = jest.fn();

function render(props: { confirmsDiscard?: boolean; keyboardActive?: boolean; contentKey?: string } = {}) {
  act(() =>
    root.render(
      <>
        <button type="button" id="chip">Event</button>
        <a href="#mail" id="mail">Mail</a>
        <EventEditorPanel
          ariaLabel="Design review"
          confirmsDiscard={props.confirmsDiscard ?? false}
          contentKey={props.contentKey ?? "event-1"}
          keyboardActive={props.keyboardActive ?? true}
          onClose={onClose}
          onLeaveThen={onLeaveThen}
        >
          <p>Details</p>
        </EventEditorPanel>
      </>,
    ),
  );
}

const escape = () =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  jest.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("takes focus when an event opens", () => {
  render();
  expect(document.activeElement).toBe(container.querySelector('[data-slot="event-panel"]'));
});

it("closes on Escape, but not while a menu or another surface has the keyboard", () => {
  render();
  const menu = document.createElement("div");
  menu.setAttribute("data-radix-popper-content-wrapper", "");
  document.body.appendChild(menu);
  escape();
  expect(onClose).not.toHaveBeenCalled();
  menu.remove();
  render({ keyboardActive: false });
  escape();
  expect(onClose).not.toHaveBeenCalled();
  render();
  escape();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("asks before a link leaves unsaved changes, then follows it", () => {
  const clicked = jest.fn((event: Event) => event.preventDefault());
  render({ confirmsDiscard: true });
  const link = container.querySelector<HTMLAnchorElement>("#mail");
  link?.addEventListener("click", clicked);
  act(() => link?.click());
  expect(clicked).not.toHaveBeenCalled();
  expect(onLeaveThen).toHaveBeenCalledTimes(1);

  const leave = onLeaveThen.mock.calls[0]?.[0] as () => void;
  act(() => leave());
  expect(clicked).toHaveBeenCalledTimes(1);
});

it("lets links through when nothing is unsaved", () => {
  const clicked = jest.fn((event: Event) => event.preventDefault());
  render();
  const link = container.querySelector<HTMLAnchorElement>("#mail");
  link?.addEventListener("click", clicked);
  act(() => link?.click());
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(onLeaveThen).not.toHaveBeenCalled();
});

it("slides off still showing the closed event, and lets the calendar take its room back", () => {
  const slides: Animation[] = [];
  const animate = jest.fn(() => {
    const slide = Object.assign(new EventTarget(), { pause() {}, play() {}, cancel() {}, playState: "running" });
    slides.push(slide as Partial<Animation> as Animation);
    return slide as Partial<Animation> as Animation;
  });
  // jsdom has no WAAPI; each slide finishes when the test says so.
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
  const layer = (open: boolean, text: string) => (
    <div style={{ columnGap: "12px" }}>
      <div data-slot="calendar-sheet">
        <div data-testid="day" />
      </div>
      <EventEditorPanelLayer
        open={open}
        ariaLabel="Design review"
        confirmsDiscard={false}
        contentKey="event-1"
        keyboardActive
        onClose={onClose}
        onLeaveThen={onLeaveThen}
      >
        <p>{text}</p>
      </EventEditorPanelLayer>
    </div>
  );
  const panel = () => container.querySelector<HTMLElement>('[data-slot="event-panel"]');
  const sheet = () => container.querySelector<HTMLElement>('[data-slot="calendar-sheet"]');
  const finish = (slide: Animation | undefined) => act(() => void slide?.dispatchEvent(new Event("finish")));

  act(() => root.render(layer(true, "Design review")));
  expect(panel()?.dataset.placement).toBe("over");
  expect(sheet()?.style.getPropertyValue("--calendar-room")).toBe("12px");
  finish(slides.at(-1));
  expect(panel()?.dataset.placement).toBeUndefined();
  expect(sheet()?.style.getPropertyValue("--calendar-room")).toBe("");

  // A day sits further right once the calendar has its room back, so closing has to glide it there.
  const day = container.querySelector<HTMLElement>('[data-testid="day"]');
  if (!day) throw new Error("day missing");
  day.getBoundingClientRect = () => ({ left: sheet()?.style.getPropertyValue("--calendar-room") ? 0 : 12 }) as DOMRect;
  act(() => root.render(layer(false, "New event")));
  expect(animate.mock.contexts).toContain(day);
  expect(panel()?.hasAttribute("inert")).toBe(true);
  expect(panel()?.textContent).toBe("Design review");
  finish(slides.at(-1));
  expect(panel()).toBeNull();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
});
