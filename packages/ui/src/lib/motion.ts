import { afterPaint } from "@workspace/calendar-core/after-paint";

/** GSAP curve equivalents as CSS cubic-beziers so WAAPI can run them on the compositor. */
export const MOTION_EASING = {
  /** power3.out */
  reveal: "cubic-bezier(0.215, 0.61, 0.355, 1)",
  /** power2.out */
  soft: "cubic-bezier(0.25, 0.46, 0.45, 0.94)",
  /** CSS ease-out, so exits slow into their hidden state like entrances do. */
  exit: "cubic-bezier(0, 0, 0.58, 1)",
  /** back.out(1.55) */
  overshoot: "cubic-bezier(0.34, 1.56, 0.64, 1)",
  /** expo.out: a line slides up out of its mask quickly and settles slowly. */
  expo: "cubic-bezier(0.16, 1, 0.3, 1)",
  /** sine.inOut */
  gentle: "cubic-bezier(0.37, 0, 0.63, 1)",
} as const;

/** How long a sheet takes to slide in beside the page, and off it again. */
export const DRAWER_SLIDE_MS = 240;

/** Set while a CSS entrance waits for its first paint; globals.css pauses the animation on its first keyframe. */
export const MOTION_PENDING_ATTRIBUTE = "data-motion-pending";

export interface MotionOffset {
  x?: number;
  y?: number;
  scale?: number;
  /** Pixels of blur the element sharpens from; only for staged entrances of small chunks. */
  blur?: number;
}

function offsetTransform({ x = 0, y = 0, scale = 1 }: MotionOffset) {
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

/** Movement, scale and blur keyframes; reduced motion drops them and keeps only the opacity fade. */
function offsetKeyframes(offset: MotionOffset | null): [Keyframe, Keyframe] {
  if (!offset || prefersReducedMotion()) return [{}, {}];
  const from: Keyframe = { transform: offsetTransform(offset) };
  const to: Keyframe = { transform: "none" };
  if (offset.blur) {
    from.filter = `blur(${offset.blur}px)`;
    to.filter = "blur(0px)";
  }
  return [from, to];
}

function canAnimate(element: Element) {
  return typeof element.animate === "function";
}

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/** Reduced motion keeps the end state but skips the movement, matching Reanimated's default on native. */
function motionDuration(duration: number) {
  return prefersReducedMotion() ? 0 : duration;
}

/** Holds a WAAPI entrance on its first keyframe until its content has painted; `canPlay` false then skips to the end state. */
export function playAfterPaint(
  animation: Animation,
  canPlay?: () => boolean,
): Animation {
  if (prefersReducedMotion()) return animation;
  animation.pause();
  const cancelWait = afterPaint(() => {
    if (animation.playState !== "paused") return;
    if (canPlay && !canPlay()) animation.cancel();
    else animation.play();
  });
  animation.addEventListener("cancel", cancelWait, { once: true });
  return animation;
}

/** CSS-keyframe twin of `playAfterPaint`; call the returned release when a close must not wait. */
export function holdUntilPainted(element: HTMLElement): () => void {
  element.setAttribute(MOTION_PENDING_ATTRIBUTE, "");
  let cancelWait = () => {};
  const release = () => {
    cancelWait();
    element.removeAttribute(MOTION_PENDING_ATTRIBUTE);
  };
  cancelWait = afterPaint(release);
  return release;
}

/** Opacity/transform-only entrance, so Firefox and Safari composite it. */
export function slideFadeIn(
  element: HTMLElement,
  offset: MotionOffset | null,
  options: { duration: number; easing?: string; delay?: number },
): Animation | null {
  if (!canAnimate(element)) return null;
  const [moveFrom, moveTo] = offsetKeyframes(offset);
  // An inline 0 is a pre-hide, so drop it or the element vanishes again once the fade ends.
  if (Number(element.style.opacity) === 0) element.style.removeProperty("opacity");
  const from: Keyframe = { opacity: 0, visibility: "visible", ...moveFrom };
  // Ends on the element's own inline opacity (e.g. 0.85 previews) instead of snapping there after the fade.
  const to: Keyframe = { opacity: element.style.opacity || 1, visibility: "visible", ...moveTo };
  const delay = prefersReducedMotion() ? 0 : (options.delay ?? 0);
  return playAfterPaint(
    element.animate([from, to], {
      duration: options.duration,
      easing: options.easing ?? MOTION_EASING.reveal,
      delay,
      fill: delay > 0 ? "backwards" : "none",
    }),
  );
}

/** FLIP: animates a reposition with transform instead of geometry. */
export function moveFrom(
  element: HTMLElement,
  offset: MotionOffset,
  options: { duration: number; easing?: string },
): Animation | null {
  if (!canAnimate(element)) return null;
  return playAfterPaint(
    element.animate([{ transform: offsetTransform(offset) }, { transform: "none" }], {
      duration: motionDuration(options.duration),
      easing: options.easing ?? MOTION_EASING.soft,
    }),
  );
}

/** Mirror of `moveFrom` that starts at once and holds the moved end state, for exits such as a drawer sliding off; cancel it to bring the element back. */
export function moveTo(
  element: HTMLElement,
  offset: MotionOffset,
  options: { duration: number; easing?: string; from?: MotionOffset },
): Animation | null {
  if (!canAnimate(element)) return null;
  const from = options.from ? offsetTransform(options.from) : "none";
  return element.animate([{ transform: from }, { transform: offsetTransform(offset) }], {
    duration: motionDuration(options.duration),
    easing: options.easing ?? MOTION_EASING.exit,
    fill: "forwards",
  });
}

/** FLIP for a layout change under `root`: runs `change`, then glides each outermost element whose left edge moved from where it was on screen. */
export function moveLayout(
  root: HTMLElement,
  change: () => void,
  options: { duration: number; easing?: string },
): Animation[] {
  // Read before `change`, so elements still gliding from an earlier change start from where they are.
  const before = new Map(Array.from(root.querySelectorAll("*"), (element) => [element, element.getBoundingClientRect()]));
  change();
  const animations: Animation[] = [];
  const visit = (parent: Element) => {
    for (const element of parent.children) {
      const from = before.get(element);
      if (!from) continue;
      const shift = from.left - element.getBoundingClientRect().left;
      if (Math.abs(shift) < 0.5 || !(element instanceof HTMLElement)) {
        visit(element);
        continue;
      }
      const animation = moveFrom(element, { x: shift }, options);
      if (animation) animations.push(animation);
    }
  };
  visit(root);
  return animations;
}

export interface RevealStep {
  selector: string;
  offset: MotionOffset | null;
  duration: number;
  delay?: number;
  stagger?: number;
  easing?: string;
}

export function revealSequence(root: ParentNode, steps: RevealStep[]): () => void {
  const animations = steps.flatMap((step) =>
    Array.from(root.querySelectorAll<HTMLElement>(step.selector), (element, index) =>
      slideFadeIn(element, step.offset, {
        duration: step.duration,
        easing: step.easing,
        delay: (step.delay ?? 0) + index * (step.stagger ?? 0),
      }),
    ),
  );
  return () => {
    for (const animation of animations) animation?.cancel();
  };
}

/** A staged scene of elements moving on one clock from the first paint, with callbacks along the way; reduced motion jumps to its end. */
export function playScene(
  root: Element,
  parts: { element: Element; keyframes: Keyframe[] }[],
  cues: { at: number; run: () => void }[],
  duration: number,
): { setSpeed: (rate: number) => void; setPaused: (paused: boolean) => void; stop: () => void } {
  if (!canAnimate(root)) {
    for (const cue of cues) cue.run();
    return { setSpeed: () => undefined, setPaused: () => undefined, stop: () => undefined };
  }
  const timing = (ms: number): KeyframeAnimationOptions => ({ duration: motionDuration(ms), fill: "both" });
  const moves = parts.map(({ element, keyframes }) => element.animate(keyframes, timing(duration)));
  const clocks = cues.map(({ at, run }) => {
    const clock = root.animate(null, timing(at));
    clock.finished.then(run, () => undefined);
    return clock;
  });
  const animations = [...moves, ...clocks].map((animation) => playAfterPaint(animation));
  return {
    setSpeed: (rate) => {
      for (const animation of animations) animation.updatePlaybackRate(rate);
    },
    setPaused: (paused) => {
      for (const animation of animations) {
        // One that has finished would start over if it were played again.
        if (paused && animation.playState === "running") animation.pause();
        else if (!paused && animation.playState === "paused") animation.play();
      }
    },
    stop: () => {
      for (const animation of animations) animation.cancel();
    },
  };
}

/** Endless loading loop that starts at once; reduced motion leaves the element still. */
export function loopMotion(
  element: Element,
  keyframes: Keyframe[],
  options: { duration: number; alternate?: boolean; easing?: string },
): Animation | null {
  if (!canAnimate(element) || prefersReducedMotion()) return null;
  return element.animate(keyframes, {
    duration: options.duration,
    easing: options.easing ?? MOTION_EASING.gentle,
    iterations: Infinity,
    direction: options.alternate ? "alternate" : "normal",
  });
}

/** Slides an element taller than its frame up with the page, reaching its bottom edge as the page ends but never faster than `maxRate` of the scroll. */
export function followPageScroll(
  element: HTMLElement,
  frame: HTMLElement,
  maxRate = 0.15,
): () => void {
  if (prefersReducedMotion()) return () => {};
  let request = 0;
  const update = () => {
    request = 0;
    const { scrollHeight, clientHeight } = document.documentElement;
    const scrollRange = Math.max(scrollHeight - clientHeight, 0);
    const slack = element.offsetHeight - frame.clientHeight;
    const rate = scrollRange > 0 ? Math.min(maxRate, slack / scrollRange) : 0;
    // Clamped so Safari's rubber-band overscroll never opens a gap at the frame's edge.
    const scrolled = Math.min(Math.max(window.scrollY, 0), scrollRange);
    element.style.transform = `translateY(${-scrolled * rate}px)`;
  };
  const schedule = () => {
    request ||= requestAnimationFrame(update);
  };
  // The page grows when a licenses group opens, which fires no scroll event.
  const resize = new ResizeObserver(schedule);
  resize.observe(document.body);
  resize.observe(frame);
  window.addEventListener("scroll", schedule, { passive: true });
  return () => {
    window.removeEventListener("scroll", schedule);
    resize.disconnect();
    cancelAnimationFrame(request);
    element.style.removeProperty("transform");
  };
}

/** Mirror of `slideFadeIn` that holds the hidden end state; cancel it before showing the element again. */
export function slideFadeOut(
  element: HTMLElement,
  offset: MotionOffset | null,
  options: { duration: number; easing?: string },
): Animation | null {
  if (!canAnimate(element)) return null;
  const [moveTo, moveFrom] = offsetKeyframes(offset);
  const from: Keyframe = { opacity: 1, visibility: "visible", ...moveFrom };
  const to: Keyframe = { opacity: 0, visibility: "hidden", ...moveTo };
  return element.animate([from, to], {
    duration: options.duration,
    easing: options.easing ?? MOTION_EASING.exit,
    fill: "forwards",
  });
}
