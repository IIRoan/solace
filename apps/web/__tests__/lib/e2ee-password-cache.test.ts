/** @jest-environment jsdom */

import { afterEach, describe, expect, it } from "@jest/globals";

import {
  clearAuthPasswords,
  clearLegacyRememberedPassword,
  clearPendingAuthPassword,
  peekPendingAuthEmail,
  peekPendingAuthPassword,
  storePendingAuthPassword,
} from "@/lib/e2ee-password-cache";

const EMAIL = "owner@solace.test";

describe("e2ee auth password cache", () => {
  afterEach(() => {
    clearAuthPasswords();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("keeps the sign-in password in memory only", () => {
    storePendingAuthPassword("StrongMailboxPassword!42", EMAIL);

    expect(peekPendingAuthPassword()).toBe("StrongMailboxPassword!42");
    expect(peekPendingAuthEmail()).toBe(EMAIL);
    expect(document.cookie).toBe("");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("forgets the password once cleared", () => {
    storePendingAuthPassword("StrongMailboxPassword!42", EMAIL);

    clearPendingAuthPassword();

    expect(peekPendingAuthPassword()).toBeNull();
    expect(peekPendingAuthEmail()).toBeNull();
  });

  it("keeps no address without a password to pair it with", () => {
    storePendingAuthPassword("", EMAIL);

    expect(peekPendingAuthPassword()).toBeNull();
    expect(peekPendingAuthEmail()).toBeNull();
  });

  it("keeps the exact password the server accepted, whitespace included", () => {
    storePendingAuthPassword("  StrongMailboxPassword!42  ", EMAIL);

    expect(peekPendingAuthPassword()).toBe("  StrongMailboxPassword!42  ");
    expect(peekPendingAuthEmail()).toBe(EMAIL);
  });

  it("removes the 30-day password cookie and its key that earlier builds stored", () => {
    document.cookie = "solace_enc_pw=ciphertext; path=/";
    localStorage.setItem("solace:enc-device-key", "jwk");
    sessionStorage.setItem("solace:enc-fresh-sign-in", "1");

    clearLegacyRememberedPassword();

    expect(document.cookie).not.toContain("solace_enc_pw");
    expect(localStorage.getItem("solace:enc-device-key")).toBeNull();
    expect(sessionStorage.getItem("solace:enc-fresh-sign-in")).toBeNull();
  });

  it("clears the legacy copy whenever all passwords are cleared", () => {
    document.cookie = "solace_enc_pw=ciphertext; path=/";
    storePendingAuthPassword("StrongMailboxPassword!42", EMAIL);

    clearAuthPasswords();

    expect(peekPendingAuthPassword()).toBeNull();
    expect(document.cookie).not.toContain("solace_enc_pw");
  });
});
