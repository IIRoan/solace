import type { ReactNode, Ref } from "react";

const React = require("react");

type WithChildren = { children?: ReactNode };

function motionValue(initial: unknown) {
  return {
    get: () => initial,
    set: () => {},
    jump: () => {},
    on: () => () => {},
  };
}

const motion = new Proxy(
  {},
  {
    get: () =>
      React.forwardRef(function MotionProxy(
        props: WithChildren,
        ref: Ref<HTMLElement>,
      ) {
        return React.createElement("span", { ...props, ref }, props.children);
      }),
  },
);

module.exports = {
  AnimatePresence: ({ children }: WithChildren) => children,
  LazyMotion: ({ children }: WithChildren) => children,
  animate: () => ({ stop() {} }),
  domAnimation: {},
  m: motion,
  motion,
  useMotionValue: (value: unknown) => motionValue(value),
  useReducedMotion: () => true,
  useSpring: (value: unknown) => value,
  useTransform: () => motionValue(0),
  useVelocity: () => motionValue(0),
};
