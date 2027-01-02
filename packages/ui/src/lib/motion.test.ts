/** @jest-environment jsdom */

import {
  MOTION_PENDING_ATTRIBUTE,
  followPageScroll,
  holdUntilPainted,
  loopMotion,
  moveFrom,
  moveLayout,
  moveTo,
  playAfterPaint,
  playScene,
  revealSequence,
  slideFadeIn,
  slideFadeOut,
} from "./motion";

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

function fakeAnimation() {
  const animation = Object.assign(new EventTarget(), {
    playState: "running" as AnimationPlayState,
    pause: jest.fn(() => {
      animation.playState = "paused";
    }),
    play: jest.fn(() => {
      animation.playState = "running";
    }),
    cancel: jest.fn(() => {
      animation.playState = "idle";
      animation.dispatchEvent(new Event("cancel"));
    }),
  });
  return animation;
}

type AnimateCall = [Keyframe[], KeyframeAnimationOptions];
let animate: jest.Mock<Animation, AnimateCall>;
let reducedMotion = false;

beforeEach(() => {
  reducedMotion = false;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: reducedMotion }),
  });
  animate = jest.fn<Animation, AnimateCall>(
    () => fakeAnimation() as Partial<Animation> as Animation,
  );
  // jsdom has no WAAPI; the stub records what each helper asks the compositor to run.
  HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
});

function firstAnimateCall(): AnimateCall {
  const call = animate.mock.calls[0];
  if (!call) throw new Error("animate was not called");
  return call;
}

afterEach(() => {
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
});

describe("playAfterPaint", () => {
  it("holds the first keyframe until two frames have painted", async () => {
    const animation = fakeAnimation();
    playAfterPaint(animation as Partial<Animation> as Animation);
    expect(animation.playState).toBe("paused");

    await nextFrame();
    expect(animation.play).not.toHaveBeenCalled();

    await nextFrame();
    expect(animation.play).toHaveBeenCalledTimes(1);
  });

  it("drops the wait when the entrance is cancelled before it starts", async () => {
    const animation = fakeAnimation();
    playAfterPaint(animation as Partial<Animation> as Animation);
    animation.cancel();

    await nextFrame();
    await nextFrame();
    expect(animation.play).not.toHaveBeenCalled();
    expect(animation.playState).toBe("idle");
  });

  it("skips to the end state when the guard fails once painted", async () => {
    const animation = fakeAnimation();
    let canPlay = true;
    playAfterPaint(animation as Partial<Animation> as Animation, () => canPlay);
    canPlay = false;

    await nextFrame();
    await nextFrame();
    expect(animation.play).not.toHaveBeenCalled();
    expect(animation.playState).toBe("idle");
  });

  it("does not wait under reduced motion", () => {
    reducedMotion = true;
    const animation = fakeAnimation();
    playAfterPaint(animation as Partial<Animation> as Animation);
    expect(animation.pause).not.toHaveBeenCalled();
  });
});

describe("holdUntilPainted", () => {
  it("pauses a CSS entrance until painted, or until released for a close", async () => {
    const held = document.createElement("div");
    holdUntilPainted(held);
    expect(held.hasAttribute(MOTION_PENDING_ATTRIBUTE)).toBe(true);
    await nextFrame();
    expect(held.hasAttribute(MOTION_PENDING_ATTRIBUTE)).toBe(true);
    await nextFrame();
    expect(held.hasAttribute(MOTION_PENDING_ATTRIBUTE)).toBe(false);

    const closing = document.createElement("div");
    holdUntilPainted(closing)();
    expect(closing.hasAttribute(MOTION_PENDING_ATTRIBUTE)).toBe(false);
  });
});

describe("playScene", () => {
  type Clock = ReturnType<typeof fakeAnimation> & { finish: () => void; updatePlaybackRate: jest.Mock };
  const clocks: Clock[] = [];
  const scene = () => {
    const said: string[] = [];
    const root = document.createElement("div");
    const playing = playScene(
      root,
      [{ element: document.createElement("div"), keyframes: [{ opacity: 0 }, { opacity: 1 }] }],
      [{ at: 300, run: () => said.push("no") }, { at: 900, run: () => said.push("fine") }],
      1000,
    );
    return { said, playing };
  };

  beforeEach(() => {
    clocks.length = 0;
    animate.mockImplementation(() => {
      let finish = () => {};
      const finished = new Promise<void>((resolve, reject) => {
        finish = resolve;
        queueMicrotask(() => clock.addEventListener("cancel", () => reject(new Error("cancelled"))));
      });
      // Browsers mark a cancelled animation's rejection as handled.
      finished.catch(() => undefined);
      const clock: Clock = Object.assign(fakeAnimation(), { finished, finish: () => finish(), updatePlaybackRate: jest.fn() });
      clocks.push(clock);
      return clock as object as Animation;
    });
  });

  it("starts every part and cue together once painted, and calls back as each cue is reached", async () => {
    const { said } = scene();
    expect(clocks.map(({ playState }) => playState)).toEqual(["paused", "paused", "paused"]);
    await nextFrame();
    await nextFrame();
    expect(clocks.map(({ playState }) => playState)).toEqual(["running", "running", "running"]);
    expect(animate.mock.calls.map(([, timing]) => timing.duration)).toEqual([1000, 300, 900]);

    clocks[1]?.finish();
    await nextFrame();
    expect(said).toEqual(["no"]);
  });

  it("speeds up parts and cues alike, and says nothing more once stopped", async () => {
    const { said, playing } = scene();
    playing.setSpeed(6);
    for (const clock of clocks) expect(clock.updatePlaybackRate).toHaveBeenCalledWith(6);
    await nextFrame();
    playing.stop();
    await nextFrame();
    expect(said).toEqual([]);
  });

  it("goes on from where it was paused, without starting over what has finished", async () => {
    const { playing } = scene();
    await nextFrame();
    await nextFrame();
    Object.assign(clocks[1] ?? {}, { playState: "finished" });
    playing.setPaused(true);
    expect(clocks.map(({ playState }) => playState)).toEqual(["paused", "finished", "paused"]);
    playing.setPaused(false);
    expect(clocks.map(({ playState }) => playState)).toEqual(["running", "finished", "running"]);
  });

  it("jumps to the end under reduced motion", () => {
    reducedMotion = true;
    scene();
    expect(animate.mock.calls.map(([, timing]) => timing.duration)).toEqual([0, 0, 0]);
  });
});

describe("slideFadeIn", () => {
  it("ends on the element's own inline opacity instead of snapping to it afterwards", () => {
    const preview = document.createElement("div");
    preview.style.opacity = "0.85";
    slideFadeIn(preview, null, { duration: 200 });

    const [keyframes] = firstAnimateCall();
    expect(keyframes[0]).toMatchObject({ opacity: 0 });
    expect(keyframes[1]).toMatchObject({ opacity: "0.85" });
  });

  it("reveals an element pre-hidden with inline opacity 0 and keeps it shown after the fade", () => {
    const hidden = document.createElement("div");
    hidden.style.opacity = "0";
    slideFadeIn(hidden, null, { duration: 200 });

    const [keyframes] = firstAnimateCall();
    expect(keyframes[1]).toMatchObject({ opacity: 1 });
    expect(hidden.style.opacity).toBe("");
  });

  it("sharpens a staged entrance from its blur together with the slide", () => {
    slideFadeIn(document.createElement("div"), { y: 12, blur: 4 }, { duration: 300 });

    const [keyframes] = firstAnimateCall();
    expect(keyframes[0]).toMatchObject({ filter: "blur(4px)", transform: "translate(0px, 12px) scale(1)" });
    expect(keyframes[1]).toMatchObject({ filter: "blur(0px)", transform: "none" });
  });

  it("keeps only the opacity fade under reduced motion", () => {
    reducedMotion = true;
    slideFadeIn(document.createElement("div"), { y: 12, blur: 4 }, { duration: 300, delay: 100 });

    const [keyframes, options] = firstAnimateCall();
    expect(keyframes).toEqual([
      { opacity: 0, visibility: "visible" },
      { opacity: 1, visibility: "visible" },
    ]);
    expect(options).toMatchObject({ duration: 300, delay: 0 });
  });

  it("keeps a delayed entrance hidden until its delay ends", () => {
    slideFadeIn(document.createElement("div"), { y: 8 }, { duration: 200, delay: 90 });

    const [, options] = firstAnimateCall();
    expect(options).toMatchObject({ delay: 90, fill: "backwards" });
  });
});

describe("slideFadeOut", () => {
  it("eases out and fades in place under reduced motion", () => {
    reducedMotion = true;
    slideFadeOut(document.createElement("div"), { y: -12 }, { duration: 150 });

    const [keyframes, options] = firstAnimateCall();
    expect(keyframes).toEqual([
      { opacity: 1, visibility: "visible" },
      { opacity: 0, visibility: "hidden" },
    ]);
    expect(options).toMatchObject({ duration: 150, easing: "cubic-bezier(0, 0, 0.58, 1)" });
  });
});

describe("revealSequence", () => {
  it("staggers each step's matches from the step's delay and cancels them together", () => {
    const root = document.createElement("div");
    root.innerHTML = '<p data-a></p><p data-b></p><p data-b></p>';
    const cancel = revealSequence(root, [
      { selector: "[data-a]", offset: null, duration: 100 },
      { selector: "[data-b]", offset: { y: 8 }, duration: 100, delay: 50, stagger: 20 },
    ]);

    expect(animate.mock.calls.map(([, options]) => options.delay)).toEqual([0, 50, 70]);
    cancel();
    for (const result of animate.mock.results) {
      expect((result.value as Animation).playState).toBe("idle");
    }
  });
});

describe("moveFrom", () => {
  it("animates only transform from the previous spot to the laid-out one", () => {
    moveFrom(document.createElement("div"), { x: 12, y: -4 }, { duration: 220 });

    const [keyframes] = firstAnimateCall();
    expect(keyframes).toEqual([
      { transform: "translate(12px, -4px) scale(1)" },
      { transform: "none" },
    ]);
  });
});

describe("moveTo", () => {
  it("leaves from where an interrupted slide left the element", () => {
    moveTo(document.createElement("div"), { x: 384 }, { duration: 240, from: { x: 90 } });

    const [keyframes, options] = firstAnimateCall();
    expect(keyframes).toEqual([
      { transform: "translate(90px, 0px) scale(1)" },
      { transform: "translate(384px, 0px) scale(1)" },
    ]);
    expect(options.fill).toBe("forwards");
  });
});

describe("moveLayout", () => {
  it("glides each outermost element whose left edge moved back from where it was", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div id="still"><span id="inside"></span></div><div id="column"><span id="chip"></span></div>';
    const lefts = new Map([["still", 0], ["inside", 10], ["column", 200], ["chip", 210]]);
    const rect = jest
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        return { left: lefts.get(this.id) ?? 0 } as DOMRect;
      });

    const animations = moveLayout(
      root,
      () => {
        lefts.set("inside", 4);
        lefts.set("column", 120);
        lefts.set("chip", 130);
      },
      { duration: 240 },
    );

    expect(animations).toHaveLength(2);
    expect(animate.mock.contexts.map((element) => (element as Element).id)).toEqual(["inside", "column"]);
    expect(animate.mock.calls.map(([keyframes]) => keyframes[0])).toEqual([
      { transform: "translate(6px, 0px) scale(1)" },
      { transform: "translate(80px, 0px) scale(1)" },
    ]);
    rect.mockRestore();
  });
});

describe("loopMotion", () => {
  it("runs a loading loop forever without waiting for paint", () => {
    const element = document.createElement("div");
    const pulse = [{ opacity: 1 }, { opacity: 0.58 }];
    const animation = loopMotion(element, pulse, { duration: 1200, alternate: true });
    expect(animation?.pause).not.toHaveBeenCalled();
    expect(firstAnimateCall()).toEqual([
      pulse,
      expect.objectContaining({ iterations: Infinity, direction: "alternate" }),
    ]);
  });

  it("supports constant-speed loops without an ease-in stall", () => {
    const frames = [{ transform: "translateX(-270px)" }, { transform: "translateX(-18px)" }];
    loopMotion(document.createElement("div"), frames, { duration: 60_000, alternate: true, easing: "linear" });
    expect(firstAnimateCall()).toEqual([
      frames,
      expect.objectContaining({ duration: 60_000, easing: "linear", direction: "alternate" }),
    ]);
  });

  it("leaves the element still under reduced motion", () => {
    reducedMotion = true;
    expect(loopMotion(document.createElement("div"), [], { duration: 2400 })).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });
});

describe("followPageScroll", () => {
  const disconnect = jest.fn();
  let resized: () => void = () => {};
  let stop: () => void = () => {};

  function setPage(scrollHeight: number, scrollY: number) {
    const root = document.documentElement;
    Object.defineProperty(root, "scrollHeight", { configurable: true, value: scrollHeight });
    Object.defineProperty(root, "clientHeight", { configurable: true, value: 1000 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: scrollY });
  }

  /** An image 200px taller than its frame. */
  function follow() {
    const image = document.createElement("div");
    const frame = document.createElement("div");
    Object.defineProperty(image, "offsetHeight", { value: 1200 });
    Object.defineProperty(frame, "clientHeight", { value: 1000 });
    stop = followPageScroll(image, frame);
    return image;
  }

  async function scroll() {
    window.dispatchEvent(new Event("scroll"));
    await nextFrame();
  }

  beforeEach(() => {
    disconnect.mockClear();
    Object.assign(globalThis, {
      ResizeObserver: class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    });
  });

  afterEach(() => {
    stop();
    stop = () => {};
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    Reflect.deleteProperty(document.documentElement, "clientHeight");
    Reflect.deleteProperty(window, "scrollY");
    Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  it("spends the whole spare height across a long page", async () => {
    const image = follow();
    setPage(6000, 2500);
    await scroll();
    expect(image.style.transform).toBe("translateY(-100px)");
    setPage(6000, 5000);
    await scroll();
    expect(image.style.transform).toBe("translateY(-200px)");
  });

  it("keeps drifting slowly on a short page instead of racing through the spare height", async () => {
    const image = follow();
    setPage(1400, 400);
    await scroll();
    expect(image.style.transform).toBe("translateY(-60px)");
  });

  it("stays put when the page cannot scroll", async () => {
    const image = follow();
    setPage(1000, 0);
    await scroll();
    expect(image.style.transform).toBe("translateY(0px)");
  });

  it("never opens a gap during rubber-band overscroll", async () => {
    const image = follow();
    setPage(6000, -50);
    await scroll();
    expect(image.style.transform).toBe("translateY(0px)");
    setPage(6000, 5100);
    await scroll();
    expect(image.style.transform).toBe("translateY(-200px)");
  });

  it("recalculates when the page grows without a scroll event", async () => {
    const image = follow();
    setPage(6000, 2500);
    await scroll();
    setPage(11000, 2500);
    resized();
    await nextFrame();
    expect(image.style.transform).toBe("translateY(-50px)");
  });

  it("leaves the element still under reduced motion", async () => {
    reducedMotion = true;
    const image = follow();
    setPage(6000, 2500);
    await scroll();
    expect(image.style.transform).toBe("");
  });

  it("stops following and clears its position when cleaned up", async () => {
    const image = follow();
    setPage(6000, 2500);
    await scroll();
    stop();
    expect(disconnect).toHaveBeenCalled();
    expect(image.style.transform).toBe("");
    await scroll();
    expect(image.style.transform).toBe("");
  });
});
