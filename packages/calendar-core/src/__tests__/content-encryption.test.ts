import { describe, expect, it } from "@jest/globals";

import { findPlaintextEventContentFields, newClientEntityId } from "../index";

describe("content encryption helpers", () => {
  it("encodes generated entity ids as 32 lowercase hex digits", () => {
    expect(newClientEntityId()).toMatch(/^[a-f0-9]{32}$/);
  });

  it("finds non-empty plaintext event content fields", () => {
    expect(
      findPlaintextEventContentFields({
        title: "",
        description: "  ",
        location: "Clinic",
      }),
    ).toEqual(["location"]);
  });
});
