jest.mock("openpgp/dist/openpgp.mjs", () => ({ PacketList: class {} }));
jest.mock("./openpgp-hermes-patch", () => ({
  applyHermesPacketListPatch: jest.fn(),
}));

const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "navigator", original);
  else Reflect.deleteProperty(globalThis, "navigator");
});

it.each([
  undefined,
  Object.freeze({}),
  Object.freeze({ userAgent: "Existing host" }),
  {},
])(
  "loads OpenPGP with missing, read-only or preconfigured navigator values",
  (navigator) => {
    Object.defineProperty(globalThis, "navigator", {
      value: navigator,
      configurable: true,
    });
    expect(() =>
      jest.isolateModules(() => {
        jest.requireActual("./openpgp-browser");
      }),
    ).not.toThrow();
  },
);
