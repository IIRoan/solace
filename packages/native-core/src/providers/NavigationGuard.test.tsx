/** @jest-environment jsdom */

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert, AppState, type AlertButton } from "react-native";
import {
  SIGN_IN_TO_UNLOCK_NOTICE,
  UNLOCK_FAILED_NOTICE,
  KEY_RECOVERY_NOTICE,
} from "@workspace/calendar-core/product-info";
import { UntrustedMailDomainError } from "@workspace/calendar-core";
import { NavigationGuard, useWorkspaceReady } from "./NavigationGuard";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import {
  activateSessionData,
  closeSessionData,
  suspendSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";
import type { AuthenticatedSessionInput } from "@workspace/native-core/lib/startup-crypto";

const mockQueryClient = { invalidateQueries: jest.fn(async () => undefined) };
const mockSignOut = jest.fn(async (_notice?: string) => undefined);
const mockUpgradeStoredEncryption = jest.fn(async () => true);
const mockAdoptDeviceTimezone = jest.fn(async () => true);
const mockPrepareSession = jest.fn(
  async (_input: AuthenticatedSessionInput) => undefined,
);
const mockRestoreSession = jest.fn(
  async ({
    userId,
  }: Pick<AuthenticatedSessionInput, "userId" | "isCancelled">) =>
    userId === "restored",
);
let mockBootstrap = jest.fn(() => new Promise<string | null>(() => undefined));
let mockPlatform: "ios" | "android" = "ios";
let mockE2eeReady = false;
let mockUpdate = { phase: "idle", restart: jest.fn() };
let mockAuth: {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: { id: string; email: string; name: string } | null;
  signOut: typeof mockSignOut;
};

jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  AppState: {
    currentState: "active",
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  View: ({
    children,
    accessibilityElementsHidden,
    importantForAccessibility,
  }: {
    children?: ReactNode;
    accessibilityElementsHidden?: boolean;
    importantForAccessibility?: string;
  }) => (
    <div
      aria-hidden={
        mockPlatform === "ios"
          ? accessibilityElementsHidden
          : importantForAccessibility === "no-hide-descendants"
      }
    >
      {children}
    </div>
  ),
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  useSegments: () => [],
}));

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => mockQueryClient,
}));

jest.mock("./AuthProvider", () => ({ useAuth: () => mockAuth }));
jest.mock("./AppUpdateProvider", () => ({ useAppUpdate: () => mockUpdate }));

jest.mock("./E2eeProvider", () => {
  const e2ee = {
    get isReady() {
      return mockE2eeReady;
    },
    bootstrap: (...args: unknown[]) => mockBootstrap(...(args as [])),
    clearSession: () => undefined,
    provider: null,
  };
  return { useE2ee: () => e2ee };
});

jest.mock("./PushNotificationNavigation", () => ({
  PushNotificationNavigation: () => null,
}));

jest.mock("@workspace/native-core/components/WorkspaceLoadingScreen", () => ({
  WorkspaceLoadingScreen: ({
    active,
    message,
    recovery,
  }: {
    active: boolean;
    message: string;
    recovery: {
      canRetry: boolean;
      retrying: boolean;
      signingOut: boolean;
      onRetry: () => void;
      onSignOut: () => void;
    } | null;
  }) =>
    active ? (
      <>
        <p role="status">{message}</p>
        {recovery ? (
          <>
            {recovery.canRetry ? (
              <button aria-label="Try now" disabled={recovery.retrying || recovery.signingOut} onClick={recovery.onRetry} />
            ) : null}
            <button aria-label="Sign out" disabled={recovery.signingOut} onClick={recovery.onSignOut} />
          </>
        ) : null}
      </>
    ) : null,
}));

jest.mock("@workspace/calendar-client", () => ({
  ...jest.requireActual<object>("@workspace/calendar-client"),
  upgradeStoredEncryption: () => mockUpgradeStoredEncryption(),
}));

jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: {
    setE2eeProvider: () => undefined,
    ensureDefaultCalendars: () => Promise.resolve(false),
    adoptDeviceTimezone: () => mockAdoptDeviceTimezone(),
  },
}));
jest.mock("@workspace/native-core/lib/session-query-reset", () => ({
  resetPreSessionQueries: () => Promise.resolve(),
}));

jest.mock("@workspace/native-core/lib/auth-routing", () => ({
  getAuthRedirectPath: () => null,
}));

jest.mock("@workspace/native-core/lib/constants", () => ({ API_BASE_URL: "https://api.test" }));
jest.mock("@workspace/native-core/lib/launch-splash", () => ({
  hideLaunchSplash: () => undefined,
}));
jest.mock("@workspace/native-core/hooks/use-notification-extension-sync", () => ({
  useNotificationExtensionSync: () => undefined,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

const signIn = (id: string) => {
  activateSessionData(id);
  mockAuth = {
    isAuthenticated: true,
    isLoading: false,
    user: { id, email: `${id}@solace.test`, name: id },
    signOut: mockSignOut,
  };
};

function WorkspaceReadyProbe() {
  return <output>{String(useWorkspaceReady())}</output>;
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

const renderGuard = async (prepareSession = mockPrepareSession) => {
  await act(async () => {
    root.render(
      <NavigationGuard
        homeRoute="/home"
        restoreSession={mockRestoreSession}
        prepareSession={prepareSession}
        pushTapHandler={{ route: () => null, invalidate: () => undefined }}
        notificationExtensionSecrets={{
          mailAuth: false,
          notificationKey: false,
        }}
      >
        <button data-testid="workspace-action">Create event</button>
        <WorkspaceReadyProbe />
      </NavigationGuard>,
    );
  });
};

beforeEach(() => {
  mockSignOut.mockClear();
  mockUpgradeStoredEncryption.mockClear();
  mockAdoptDeviceTimezone.mockClear();
  mockPrepareSession.mockReset().mockResolvedValue(undefined);
  mockRestoreSession.mockClear();
  jest.mocked(AppState.addEventListener).mockClear();
  jest.mocked(Alert.alert).mockClear();
  AppState.currentState = "active";
  mockBootstrap = jest.fn(() => new Promise<string | null>(() => undefined));
  mockPlatform = "ios";
  mockE2eeReady = false;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  suspendSessionData();
  jest.useRealTimers();
  container.remove();
});

it.each(["ios", "android"] as const)(
  "hides workspace actions from accessibility while preparing encryption on %s",
  async (platform) => {
    mockPlatform = platform;
    signIn("fresh");
    await renderGuard();

    expect(
      container.querySelector('[data-testid="workspace-action"]'),
    ).not.toBeNull();
    expect(
      container
        .querySelector('[data-testid="workspace-action"]')
        ?.closest('[aria-hidden="true"]'),
    ).not.toBeNull();
  },
);

it("keeps a restored encrypted workspace accessible during background startup", async () => {
  signIn("restored");
  await renderGuard();

  expect(
    container
      .querySelector('[data-testid="workspace-action"]')
      ?.closest('[aria-hidden="true"]'),
  ).toBeNull();
});

it("exposes workspace actions after encryption startup completes", async () => {
  mockE2eeReady = true;
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  signIn("ready");
  await renderGuard();

  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(
    container
      .querySelector('[data-testid="workspace-action"]')
      ?.closest('[aria-hidden="true"]'),
  ).toBeNull();
});

it("keeps startup running when a parent recreates its preparation callback", async () => {
  signIn("fresh");
  await renderGuard();
  await renderGuard(jest.fn(async (_input: AuthenticatedSessionInput) => undefined));

  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  expect(mockRestoreSession).toHaveBeenCalledTimes(1);
});

it("drops the previous user's restored workspace when another user signs in", async () => {
  signIn("restored");
  await renderGuard();
  expect(container.querySelector('[role="status"]')).toBeNull();

  signIn("fresh");
  await renderGuard();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Setting up encryption…",
  );
});

it.each([
  ["sign-in-again", SIGN_IN_TO_UNLOCK_NOTICE],
  ["cannot-open", UNLOCK_FAILED_NOTICE],
  ["recovery-needed", KEY_RECOVERY_NOTICE],
])(
  "ends a session that cannot open the account key (%s) instead of asking for a password",
  async (lock, notice) => {
    mockBootstrap = jest.fn(() => Promise.resolve(lock));
    signIn("locked");
    await renderGuard();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockSignOut).toHaveBeenCalledWith(notice);
    expect(mockUpgradeStoredEncryption).not.toHaveBeenCalled();
  },
);

it("keeps a session whose startup unlocked and re-seals what is still stored in an older form", async () => {
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  signIn("unlocked");
  await renderGuard();
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockBootstrap).toHaveBeenCalled();
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(mockUpgradeStoredEncryption).toHaveBeenCalledTimes(1);
});

it("refetches settings once the upgrade sealed them", async () => {
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  signIn("sealing");
  await renderGuard();
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockUpgradeStoredEncryption).toHaveBeenCalled();
  expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: QUERY_KEYS.settings(),
  });
});

it("shows this device's zone once the account took it over from the starting UTC", async () => {
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  mockUpgradeStoredEncryption.mockResolvedValueOnce(false);
  signIn("starting-zone");
  await renderGuard();
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockAdoptDeviceTimezone).toHaveBeenCalledTimes(1);
  expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({
    queryKey: QUERY_KEYS.settings(),
  });
});

it.each(["offline", "503"])(
  "retries a failed %s unlock without relaunching or repeating offline restoration",
  async (failure) => {
    jest.useFakeTimers();
    mockBootstrap = jest
      .fn()
      .mockRejectedValueOnce(new Error(failure))
      .mockResolvedValue(null);
    signIn("restored");
    await renderGuard();

    expect(mockPrepareSession).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(mockBootstrap).toHaveBeenCalledTimes(2);
    expect(mockRestoreSession).toHaveBeenCalledTimes(1);
    expect(mockPrepareSession).toHaveBeenCalledTimes(1);
    expect(mockSignOut).not.toHaveBeenCalled();
  },
);

/** Holds a restore that, like restoreMailSession, applies its snapshot only if it is still not cancelled when it finishes. */
const holdRestore = () => {
  const held: { applied: boolean | null; finish: (failure?: Error) => void } = {
    applied: null,
    finish: () => undefined,
  };
  mockRestoreSession.mockImplementationOnce(
    ({
      isCancelled,
    }: Pick<AuthenticatedSessionInput, "userId" | "isCancelled">) =>
      new Promise<boolean>((resolve, reject) => {
        held.finish = (failure) => {
          if (failure) {
            reject(failure);
            return;
          }
          held.applied = !isCancelled();
          resolve(held.applied);
        };
      }),
  );
  return held;
};

const isWorkspaceHidden = () =>
  container
    .querySelector('[data-testid="workspace-action"]')
    ?.closest('[aria-hidden="true"]') !== null;

it("shows a valid offline workspace whose restore finishes after the launch budget while the API stays unreachable", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn(() => Promise.reject(new Error("offline")));
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(2_000);
  });
  expect(container.querySelector('[role="status"]')).not.toBeNull();

  await act(async () => {
    restore.finish();
  });
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });

  expect(restore.applied).toBe(true);
  expect(mockRestoreSession).toHaveBeenCalledTimes(1);
  expect(mockBootstrap.mock.calls.length).toBeGreaterThan(1);
  expect(mockPrepareSession).not.toHaveBeenCalled();
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(isWorkspaceHidden()).toBe(false);
});

it("never applies a late snapshot once live mail preparation has begun", async () => {
  jest.useFakeTimers();
  mockE2eeReady = true;
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  let finishPrepare: () => void = () => undefined;
  mockPrepareSession.mockImplementationOnce(
    () =>
      new Promise<undefined>((resolve) => {
        finishPrepare = () => resolve(undefined);
      }),
  );
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(1_500);
  });
  expect(mockPrepareSession).toHaveBeenCalledTimes(1);

  await act(async () => {
    restore.finish();
  });
  expect(restore.applied).toBe(false);
  expect(isWorkspaceHidden()).toBe(true);

  await act(async () => {
    finishPrepare();
  });
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(mockPrepareSession).toHaveBeenCalledTimes(1);
});

it("never applies a late snapshot while an authoritative lock's sign-out is still pending", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn(() => Promise.resolve("cannot-open"));
  mockSignOut.mockImplementationOnce(
    () => new Promise<undefined>(() => undefined),
  );
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(1_500);
  });
  expect(mockSignOut).toHaveBeenCalledWith(UNLOCK_FAILED_NOTICE);

  await act(async () => {
    restore.finish();
  });
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });

  expect(restore.applied).toBe(false);
  expect(isWorkspaceHidden()).toBe(true);
  expect(mockPrepareSession).not.toHaveBeenCalled();
});

it.each([
  ["another account signs in", () => signIn("fresh")],
  [
    "the user signs out",
    () => {
      mockAuth = { ...mockAuth, isAuthenticated: false, user: null };
    },
  ],
])("never applies a late snapshot after %s", async (_case, change) => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn(() => Promise.reject(new Error("offline")));
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(2_000);
  });
  change();
  await renderGuard();

  await act(async () => {
    restore.finish();
  });

  expect(restore.applied).toBe(false);
  expect(mockRestoreSession).toHaveBeenCalledTimes(mockAuth.user ? 2 : 1);
  expect(mockAuth.user === null || isWorkspaceHidden()).toBe(true);
});

it("never applies a late snapshot after the guard unmounts", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn(() => Promise.reject(new Error("offline")));
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(2_000);
  });
  await act(async () => {
    root.render(null);
  });
  await act(async () => {
    restore.finish();
  });

  expect(restore.applied).toBe(false);
});

it("keeps the workspace covered when a late restore fails", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn(() => Promise.reject(new Error("offline")));
  const restore = holdRestore();
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(2_000);
  });
  await act(async () => {
    restore.finish(new Error("Storage unavailable"));
  });
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });

  expect(mockRestoreSession).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Waiting to reconnect…",
  );
  expect(isWorkspaceHidden()).toBe(true);
});

it("keeps Mail closed and says why when the server names a mail domain Solace doesn't use", async () => {
  jest.useFakeTimers();
  mockE2eeReady = true;
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  mockPrepareSession.mockRejectedValue(new UntrustedMailDomainError());
  signIn("fresh");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(2_000);
  });

  expect(mockPrepareSession).toHaveBeenCalled();
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    new UntrustedMailDomainError().message,
  );
  expect(isWorkspaceHidden()).toBe(true);
});

it("backs off repeated failures and stops retrying after recovery", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("503"))
    .mockResolvedValue(null);
  signIn("fresh");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(1000);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(2);
  await act(async () => {
    jest.advanceTimersByTime(1999);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(2);
  await act(async () => {
    jest.advanceTimersByTime(1);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(3);
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(3);
  expect(mockPrepareSession).toHaveBeenCalledTimes(1);
});

it("retries mail preparation without resetting successfully unlocked account keys", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockResolvedValue(null);
  mockPrepareSession
    .mockRejectedValueOnce(new Error("503"))
    .mockResolvedValue(undefined);
  signIn("restored");
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(1000);
  });

  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  expect(mockPrepareSession).toHaveBeenCalledTimes(2);
  expect(mockRestoreSession).toHaveBeenCalledTimes(1);
});

it("retries immediately on foreground return without overlapping startup", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockRejectedValueOnce(new Error("offline"));
  signIn("fresh");
  await renderGuard();
  const listener = jest
    .mocked(AppState.addEventListener)
    .mock.calls.at(-1)?.[1];
  expect(listener).toBeDefined();
  mockBootstrap.mockImplementation(() => new Promise(() => undefined));
  await act(async () => {
    listener?.("active");
    listener?.("active");
  });

  expect(mockBootstrap).toHaveBeenCalledTimes(2);
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(2);
});

it("starts again at once on Try now and keeps the way out in place while it runs", async () => {
  jest.useFakeTimers();
  let finish: ((lock: string | null) => void) | undefined;
  mockBootstrap = jest
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
  signIn("fresh");
  await renderGuard();
  expect(button("Try now")?.disabled).toBe(false);
  await act(async () => button("Try now")?.click());

  expect(mockBootstrap).toHaveBeenCalledTimes(2);
  expect(button("Try now")?.disabled).toBe(true);
  expect(button("Sign out")).not.toBeNull();
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(2);

  mockE2eeReady = true;
  await act(async () => finish?.(null));
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(button("Try now")).toBeNull();
});

it("starts the waiting update on Try now, for a version that cannot start any more", async () => {
  mockUpdate = { phase: "ready", restart: jest.fn() };
  mockBootstrap = jest.fn().mockRejectedValue(new Error("offline"));
  signIn("fresh");
  await renderGuard();
  await act(async () => button("Try now")?.click());
  expect(mockUpdate.restart).toHaveBeenCalledTimes(1);
  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  mockUpdate = { phase: "idle", restart: jest.fn() };
});

it("offers a way out of a first attempt only once it drags on, and Try now only once it failed", async () => {
  jest.useFakeTimers();
  signIn("fresh");
  await renderGuard();
  await act(async () => jest.advanceTimersByTime(9_999));
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(button("Try now")).toBeNull();
  expect(button("Sign out")).toBeNull();

  await act(async () => jest.advanceTimersByTime(1));
  expect(container.querySelector('[role="status"]')?.textContent).toBe("This is taking longer than usual…");
  expect(button("Try now")).toBeNull();
  expect(button("Sign out")?.disabled).toBe(false);
});

it("says it is signing out and starts nothing again once the session's data closed", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockRejectedValue(new Error("offline"));
  mockSignOut.mockImplementationOnce(async () => {
    await closeSessionData();
    await new Promise<void>(() => undefined);
  });
  signIn("fresh");
  await renderGuard();
  await act(async () => button("Sign out")?.click());
  const actions: AlertButton[] = jest.mocked(Alert.alert).mock.calls[0]?.[2] ?? [];
  await act(async () => {
    actions.find((action) => action.style === "destructive")?.onPress?.();
  });

  expect(container.querySelector('[role="status"]')?.textContent).toBe("Signing out…");
  expect(button("Try now")?.disabled).toBe(true);
  expect(button("Sign out")?.disabled).toBe(true);
  await act(async () => jest.advanceTimersByTime(60_000));
  expect(mockBootstrap).toHaveBeenCalledTimes(1);
});

it("signs out of a workspace that cannot start only once that is confirmed", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockRejectedValue(new Error("offline"));
  mockSignOut.mockRejectedValueOnce(new Error("cleanup"));
  signIn("fresh");
  await renderGuard();
  await act(async () => button("Sign out")?.click());
  expect(mockSignOut).not.toHaveBeenCalled();

  const actions: AlertButton[] = jest.mocked(Alert.alert).mock.calls[0]?.[2] ?? [];
  await act(async () => {
    actions.find((action) => action.style === "destructive")?.onPress?.();
  });
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});

it("tells the app the workspace is ready only after startup finished", async () => {
  mockE2eeReady = true;
  let finish: (() => void) | undefined;
  mockBootstrap = jest.fn(() => Promise.resolve(null));
  mockPrepareSession.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(undefined);
      }),
  );
  signIn("fresh");
  await renderGuard();
  expect(container.querySelector("output")?.textContent).toBe("false");

  await act(async () => finish?.());
  expect(container.querySelector("output")?.textContent).toBe("true");
});

it("cancels pending retries when the user signs out", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockRejectedValue(new Error("offline"));
  signIn("restored");
  await renderGuard();
  mockAuth = { ...mockAuth, isAuthenticated: false, user: null };
  await renderGuard();
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });

  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  expect(mockPrepareSession).not.toHaveBeenCalled();
});

it("waits for foreground return before retrying a backgrounded session", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(null);
  signIn("restored");
  await renderGuard();
  AppState.currentState = "background";
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  const listener = jest
    .mocked(AppState.addEventListener)
    .mock.calls.at(-1)?.[1];
  AppState.currentState = "active";
  await act(async () => {
    listener?.("active");
  });

  expect(mockBootstrap).toHaveBeenCalledTimes(2);
  expect(mockPrepareSession).toHaveBeenCalledTimes(1);
});

it("ignores an old account's late lock after another account starts", async () => {
  let finishOldBootstrap: ((lock: string | null) => void) | undefined;
  mockBootstrap = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          finishOldBootstrap = resolve;
        }),
    )
    .mockResolvedValue(null);
  signIn("restored");
  await renderGuard();
  signIn("fresh");
  await renderGuard();
  await act(async () => {
    finishOldBootstrap?.("cannot-open");
  });

  expect(mockSignOut).not.toHaveBeenCalled();
  expect(mockPrepareSession).toHaveBeenCalledTimes(1);
  expect(mockPrepareSession.mock.calls[0]?.[0].userId).toBe("fresh");
});

it("cancels pending retries when the guard unmounts", async () => {
  jest.useFakeTimers();
  mockBootstrap = jest.fn().mockRejectedValue(new Error("offline"));
  signIn("restored");
  await renderGuard();
  await act(async () => {
    root.render(null);
  });
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });

  expect(mockBootstrap).toHaveBeenCalledTimes(1);
  expect(mockPrepareSession).not.toHaveBeenCalled();
});
