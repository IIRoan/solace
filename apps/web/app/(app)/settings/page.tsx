import { Suspense } from "react";
import { SettingsPageClient } from "./_client";

export default function SettingsPage() {
  return (
    <Suspense>
      <SettingsPageClient />
    </Suspense>
  );
}
