"use client";

import { useSignOutElsewhere as useSharedSignOutElsewhere } from "@workspace/calendar-client/use-sign-out-elsewhere";
import { toast } from "@workspace/ui/lib/toast";
import { authClient } from "@/lib/auth-client";

export function useSignOutElsewhere() {
  return useSharedSignOutElsewhere({
    authClient,
    notify: (text, tone) => toast[tone](text),
  });
}
