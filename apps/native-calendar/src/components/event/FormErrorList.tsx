import {
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useAnnounce } from "@workspace/native-core/hooks/use-announce";

export function FormErrorList({
  errors,
  styles,
}: {
  errors?: string[];
  styles: { errorContainer: StyleProp<ViewStyle>; errorText: StyleProp<TextStyle> };
}) {
  useAnnounce(errors?.join(" "));
  if (!errors?.length) return null;
  return (
    <View
      style={styles.errorContainer}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      {errors.map((error) => (
        <Text key={error} style={styles.errorText}>
          {error}
        </Text>
      ))}
    </View>
  );
}
