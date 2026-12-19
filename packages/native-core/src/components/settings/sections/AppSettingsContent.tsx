import React from "react";
import { SettingsPage } from "@workspace/native-core/components/settings/SettingsPage";
import { AppDebugSettingsSection } from "@workspace/native-core/components/settings/AppDebugSettingsSection";
import { AppUpdateSettingsSection } from "@workspace/native-core/components/settings/AppUpdateSettingsSection";
import { AppInformationSettingsSection } from "@workspace/native-core/components/settings/AppInformationSettingsSection";
import { SheetScroll, SheetSection } from "@workspace/native-core/components/sheet/SheetSections";
import { SHOW_DEBUG_TOOLS } from "@workspace/native-core/lib/constants";

export function AppSettingsContent() {
  return (
    <SettingsPage title="App">
      <SheetScroll>
        <AppInformationSettingsSection />
        <SheetSection title="Updates">
          <AppUpdateSettingsSection />
        </SheetSection>

        {SHOW_DEBUG_TOOLS ? (
          <SheetSection title="Debugging">
            <AppDebugSettingsSection />
          </SheetSection>
        ) : null}
      </SheetScroll>
    </SettingsPage>
  );
}
