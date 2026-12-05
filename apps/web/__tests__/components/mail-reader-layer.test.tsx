/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import {
  MailReaderLayer,
  useMailReaderDrawer,
} from "../../components/mail/mail-app/mail-reader-layer";

let slides: Array<{ finish: () => void }> = [];

function fakeAnimate(): Animation {
  const listeners: Array<() => void> = [];
  slides.push({ finish: () => listeners.forEach((listener) => listener()) });
  // The drawer only pauses, plays, cancels and listens for "finish".
  return {
    playState: "running",
    pause() {},
    play() {},
    cancel() {},
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.splice(listeners.indexOf(listener), 1),
  } as unknown as Animation;
}

function Reader({ openKey, ready }: { openKey: string | null; ready: boolean }) {
  const drawer = useMailReaderDrawer(openKey, ready);
  return (
    <div>
      {drawer.showEmpty ? <p>Empty reader</p> : null}
      {drawer.layers.map(({ key, slideIn, leaving }) => (
        <MailReaderLayer
          key={key}
          sheet={false}
          onClose={() => {}}
          slideIn={slideIn}
          leaving={leaving}
          onEntered={() => drawer.finishEnter(key)}
          onLeft={drawer.finishLeave}
        >
          {key === openKey ? <p>{`Conversation ${key}${drawer.loaded ? "" : " loading"}`}</p> : undefined}
        </MailReaderLayer>
      ))}
    </div>
  );
}

describe("mail reader drawer", () => {
  let container: HTMLDivElement;
  let root: Root;
  const render = (openKey: string | null, ready: boolean) =>
    act(() => root.render(<Reader openKey={openKey} ready={ready} />));
  const layers = () => Array.from(container.querySelectorAll("[data-mail-reader-content]"));

  beforeEach(() => {
    slides = [];
    Object.defineProperty(HTMLElement.prototype, "animate", { value: fakeAnimate, configurable: true });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("shows a conversation at once while it loads, swaps conversations in place and slides off on close", () => {
    render("a", false);
    expect(slides).toHaveLength(1);
    expect(layers()[0]?.hasAttribute("inert")).toBe(false);
    expect(container.textContent).toContain("Conversation a loading");
    expect(container.textContent).toContain("Empty reader");
    act(() => slides[0]?.finish());
    expect(container.textContent).not.toContain("Empty reader");

    render("a", true);
    expect(container.textContent).toContain("Conversation a");
    expect(container.textContent).not.toContain("loading");
    // Another message of the same thread loads in its body, not as a new conversation.
    render("a", false);
    expect(container.textContent).not.toContain("loading");

    render("b", false);
    expect(slides).toHaveLength(1);
    expect(layers()).toHaveLength(1);
    expect(container.textContent).toContain("Conversation b loading");
    render("b", true);
    expect(container.textContent).not.toContain("loading");

    render(null, false);
    expect(slides).toHaveLength(2);
    expect(container.textContent).toContain("Empty reader");
    expect(container.textContent).toContain("Conversation b");
    act(() => slides[1]?.finish());
    expect(layers()).toHaveLength(0);
  });
});
