import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createAuthKeyFetch } from "../auth-key-fetch";

const derive = (password: string, email: string) =>
  Promise.resolve(`key(${password}|${email})`);

let sent: Record<string, unknown>[];
let replies: Response[];
const fetchImpl = jest.fn(
  (_input: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(replies.shift() ?? new Response("{}"));
  },
);
const authFetch = createAuthKeyFetch(derive, fetchImpl);

function post(path: string, body: Record<string, unknown>) {
  return authFetch(`https://api.solace.test/api/auth${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  sent = [];
  replies = [];
  fetchImpl.mockClear();
});

describe("createAuthKeyFetch", () => {
  it("resets with the key of the new password and its length rules", async () => {
    await post("/recovery/complete", {
      email: "a@solace.test",
      recoveryAuthKey: "rk2:x",
      newPassword: "new-secret-pw",
    });
    const short = await post("/recovery/complete", {
      email: "a@solace.test",
      newPassword: "short",
    });

    expect(sent).toEqual([
      {
        email: "a@solace.test",
        recoveryAuthKey: "rk2:x",
        newPassword: "key(new-secret-pw|a@solace.test)",
      },
    ]);
    expect(short.status).toBe(400);
    await expect(short.json()).resolves.toMatchObject({
      code: "PASSWORD_TOO_SHORT",
    });
  });

  it("signs in with the key instead of the password", async () => {
    await post("/sign-in/email", {
      email: "A@solace.test",
      password: "secret-pw",
    });

    expect(sent).toEqual([
      { email: "A@solace.test", password: "key(secret-pw|A@solace.test)" },
    ]);
  });

  it("never resends the password raw, whatever the API answers", async () => {
    replies = [
      new Response(
        JSON.stringify({
          code: "PASSWORD_UPGRADE_REQUIRED",
          message: "Send the password once more",
        }),
        { status: 400 },
      ),
    ];

    const response = await post("/sign-in/email", {
      email: "a@solace.test",
      password: "secret-pw",
    });

    expect(response.status).toBe(400);
    expect(sent).toEqual([
      { email: "a@solace.test", password: "key(secret-pw|a@solace.test)" },
    ]);
  });

  it("refuses a short new password without sending anything", async () => {
    const response = await post("/sign-up/email", {
      email: "a@solace.test",
      password: "short",
      name: "A",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      code: "PASSWORD_TOO_SHORT",
      message: "Password too short",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("changes a password with the keys of both", async () => {
    await post("/change-password", {
      email: "a@solace.test",
      currentPassword: "old-password",
      newPassword: "new-password",
    });

    expect(sent).toEqual([
      {
        email: "a@solace.test",
        currentPassword: "key(old-password|a@solace.test)",
        newPassword: "key(new-password|a@solace.test)",
      },
    ]);
  });

  it("leaves other requests alone", async () => {
    await post("/update-user", { name: "password" });

    expect(sent).toEqual([{ name: "password" }]);
  });
});
