/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { SIMPLELOGIN_DONE_KEYWORD } from "@workspace/calendar-core";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { MailSimpleLoginSection } from "./MailSimpleLoginSection";

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("./MailPage", () => ({
  MailPageActions: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  MailPageButton: (props: { label: string; onPress: () => void }) => <button onClick={props.onPress}>{props.label}</button>,
  MailPageLine: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  MailPageSection: (props: { title: string; lines?: ReactNode; children?: ReactNode }) => (
    <section>
      <h3>{props.title}</h3>
      {props.lines}
      {props.children}
    </section>
  ),
  MailPageTile: () => null,
}));

const FORWARD: JmapEmailMessage = {
  id: "m1",
  from: [{ name: "Rail Alerts", email: "reverse@simplelogin.co" }],
  keywords: {},
  "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=simplelogin.co"],
  "header:X-Solace-SimpleLogin:asText": "forward",
  "header:X-SimpleLogin-Envelope-To:asAddresses": [{ email: "trains@example.com" }],
  "header:X-SimpleLogin-Unsub-Behaviour:asText": "alias-disable",
  "header:List-Unsubscribe:asURLs": ["https://app.simplelogin.io/dashboard/unsubscribe/1"],
};

describe("MailSimpleLoginSection", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onRun = jest.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (message: JmapEmailMessage) =>
    act(() => root.render(<MailSimpleLoginSection message={message} identities={[]} pending={false} onRun={onRun} />));
  const labels = () => [...container.querySelectorAll("button")].map((button) => button.textContent);

  it("shows nothing for mail that did not come through an alias", () => {
    render({ id: "m2", from: FORWARD.from });

    expect(container.textContent).toBe("");
  });

  it("names the alias and runs its action only after the confirmation", () => {
    render(FORWARD);

    expect(container.querySelector("h3")?.textContent).toBe("trains@example.com");
    expect(labels()).toEqual(["Copy alias", "Disable alias"]);
    act(() => container.querySelectorAll("button")[1]?.click());
    expect(onRun).not.toHaveBeenCalled();
    const buttons = jest.mocked(Alert.alert).mock.calls[0]?.[2];
    buttons?.find((button) => button.text === "Disable alias")?.onPress?.();
    expect(onRun).toHaveBeenCalledWith(FORWARD, "run");
  });

  it("offers no second run once the action was done", () => {
    render({ ...FORWARD, keywords: { [SIMPLELOGIN_DONE_KEYWORD]: true } });

    expect(labels()).not.toContain("Disable alias");
  });
});
