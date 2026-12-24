let unlockGate: Promise<void> | null = null;
let openUnlockGate: (() => void) | null = null;

/** Warm starts render mail before the E2EE session exists; unlocks wait for it instead of failing. */
export function holdVaultUnlock(): void {
  if (unlockGate) return;
  unlockGate = new Promise<void>((resolve) => {
    openUnlockGate = resolve;
  });
}

/** Until then the server refuses what this device asks, because it cannot name its account key yet. */
export function waitForVaultUnlock(): Promise<void> {
  return unlockGate ?? Promise.resolve();
}

export function releaseVaultUnlock(): void {
  openUnlockGate?.();
  openUnlockGate = null;
  unlockGate = null;
}
