"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { accountApiService, inviteApiService } from "@/lib/api-clients";

const FIELD_VALIDATION_DEBOUNCE_MS = 500;

function useFieldCheck<T>(validate: (value: string) => Promise<T>, initial = "") {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { mutate, reset, data, isIdle, isPending } = useMutation({
    mutationFn: validate,
    gcTime: 0,
    networkMode: "always",
    retry: false,
  });

  // An invite link supplies a token before the first input event.
  useEffect(() => {
    if (initial) timer.current = setTimeout(() => mutate(initial), FIELD_VALIDATION_DEBOUNCE_MS);
    return () => clearTimeout(timer.current);
  }, [initial, mutate]);

  function check(value: string) {
    clearTimeout(timer.current);
    reset();
    if (value) timer.current = setTimeout(() => mutate(value), FIELD_VALIDATION_DEBOUNCE_MS);
  }

  return { check, data: data ?? null, waiting: isIdle || isPending };
}

async function validateEmail(value: string) {
  try {
    const { available, message } = await accountApiService.checkEmailAvailability(value);
    return { available, message };
  } catch {
    return null;
  }
}

async function validateInvite(value: string) {
  try {
    const result = await inviteApiService.validateInviteToken(value);
    if (result.valid === true) return { valid: true as const, inviterName: result.inviterName };
    return {
      valid: false as const,
      reason: result.reason ?? "This invite token is not valid. Ask for a new invite.",
    };
  } catch {
    return {
      valid: false as const,
      reason: "Unable to check the invite token. Check your connection and try again.",
    };
  }
}

export function useSignupValidation(inviteToken: string) {
  const [initialInvite] = useState(inviteToken);
  const email = useFieldCheck(validateEmail);
  const invite = useFieldCheck(validateInvite, initialInvite);
  return {
    email,
    invite,
    checkEmail: (value: string) => email.check(value.trim().toLowerCase()),
    checkInvite: (value: string) => invite.check(value.trim()),
  };
}
