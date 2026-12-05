import { Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NATIVE_STACK_SCREEN_OPTIONS } from "@workspace/native-core/lib/navigation-routes";
import { WorkspaceThemeScope } from "@workspace/native-core/providers/ThemeProvider";

/** Grabber and controls at the top of the message sheet, where a swipe down closes it. */
const READER_HEADER_HEIGHT = 64;

export default function MailLayout() {
  const insets = useSafeAreaInsets();

  return (
    <WorkspaceThemeScope>
      <Stack screenOptions={NATIVE_STACK_SCREEN_OPTIONS}>
        <Stack.Screen
          name="message/[id]"
          options={{
            animation: "slide_from_bottom",
            animationDuration: 350,
            gestureDirection: "vertical",
            // Limited to the header so scrolling the message never closes it.
            gestureResponseDistance: {
              bottom: insets.top + READER_HEADER_HEIGHT,
            },
          }}
        />
      </Stack>
    </WorkspaceThemeScope>
  );
}
