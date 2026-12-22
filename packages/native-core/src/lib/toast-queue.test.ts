import {
  enqueueToast,
  toastAnnouncement,
  toastDuration,
  toastsForScope,
  type ToastMessage,
} from "./toast-queue";

const scope = { accountId: "user-1", generation: 1 };

function toast(id: number, overrides: Partial<ToastMessage> = {}): ToastMessage {
  return { id, message: `Toast ${id}`, variant: "success", duration: 3200, scope, ...overrides };
}

describe("toast queue", () => {
  it("keeps errors and toasts with a button up long enough to act on", () => {
    expect(toastDuration("success")).toBe(3200);
    expect(toastDuration("error")).toBe(8000);
    expect(toastDuration("success", { action: { label: "Undo", onPress: jest.fn() } })).toBe(8000);
    expect(toastDuration("success", { duration: 5000 })).toBe(5000);
    expect(toastDuration("error", { duration: null })).toBeNull();
  });

  it("shows three at most, dropping the oldest timed one and never unsaved work", () => {
    const unsaved = toast(1, { duration: null });
    const shown = [2, 3, 4].reduce((list, id) => enqueueToast(list, toast(id)), [unsaved]);
    expect(shown.map(({ id }) => id)).toEqual([1, 3, 4]);
  });

  it("drops every toast with the session it was shown in", () => {
    const list = [toast(1, { duration: null }), toast(2)];
    expect(toastsForScope(list, scope)).toBe(list);
    expect(toastsForScope(list, null)).toEqual([]);
    expect(toastsForScope(list, { accountId: "user-1", generation: 2 })).toEqual([]);
  });

  it("tells a screen reader that there is something to press", () => {
    expect(toastAnnouncement({ message: "Event deleted" })).toBe("Event deleted");
    expect(toastAnnouncement({ message: "Event deleted", action: { label: "Undo", onPress: jest.fn() } })).toBe(
      "Event deleted. Undo is available at the bottom of the screen.",
    );
    expect(toastAnnouncement({ message: "The message wasn't sent.", action: { label: "Open", onPress: jest.fn() } })).toBe(
      "The message wasn't sent. Open is available at the bottom of the screen.",
    );
  });
});
