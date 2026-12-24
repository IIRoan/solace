import { getErrorMessage } from "../calendar-helpers";

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

describe("getErrorMessage", () => {
  it("shows a reason that was written for people, else the fallback", () => {
    expect(getErrorMessage(new Error("That title is too long."), "Failed to save")).toBe("That title is too long.");
    expect(getErrorMessage({ message: "Name is taken." }, "Failed to save")).toBe("Name is taken.");
    expect(getErrorMessage({ message: " " }, "Failed to save")).toBe("Failed to save");
    expect(getErrorMessage(undefined, "Failed to save")).toBe("Failed to save");
  });

  it.each([
    ["Expo on Android", new Error("fetch failed: java.net.ConnectException: Failed to connect to localhost/127.0.0.1:4001")],
    ["Expo on iOS", new Error("fetch failed: The Internet connection appears to be offline.")],
    ["Chrome", new TypeError("Failed to fetch")],
    ["Safari", new TypeError("Load failed")],
    ["Firefox", new TypeError("NetworkError when attempting to fetch resource.")],
    ["React Native", new TypeError("Network request failed")],
    ["a timeout", named("AbortError", "This operation was aborted")],
  ])("points at the connection instead of repeating %s", (_source, error) => {
    expect(getErrorMessage(error, "Failed to save.")).toBe("Failed to save. Check your connection and try again.");
    expect(getErrorMessage(error, "Sign-in failed. Please try again.")).toBe("Sign-in failed. Check your connection and try again.");
    expect(getErrorMessage(error, "Could not load more messages. Pull down to try again.")).toBe("Could not load more messages. Check your connection and try again.");
    expect(getErrorMessage(error, "Events not imported. Check the file and try again.")).toBe("Events not imported. Check your connection and try again.");
    expect(getErrorMessage(error, "Couldn't save. Check your connection.")).toBe("Couldn't save. Check your connection.");
  });
});
