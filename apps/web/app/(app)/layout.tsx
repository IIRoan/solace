import { CalendarProvider } from "@workspace/ui/components/calendar";
import { QueryProvider } from "@/components/query-provider";
import { SettingsProvider } from "@/components/settings-provider";

/** Session, encryption and account state for the signed-in app and its auth routes; public pages never load them. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <SettingsProvider>
        <CalendarProvider>{children}</CalendarProvider>
      </SettingsProvider>
    </QueryProvider>
  );
}
