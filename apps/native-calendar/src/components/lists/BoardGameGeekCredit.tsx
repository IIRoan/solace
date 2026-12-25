import React from "react";
import { Image, Pressable, StyleSheet } from "react-native";
import { openExternalLink } from "@workspace/native-core/lib/open-external-link";

/** BoardGameGeek's linked logo, which its API terms ask for wherever its data shows. */
export function BoardGameGeekCredit({ href }: { href: string }) {
  return (
    <Pressable
      onPress={() => openExternalLink(href)}
      accessibilityRole="link"
      accessibilityLabel="Powered by BoardGameGeek"
      style={({ pressed }) => [styles.link, pressed && styles.pressed]}
    >
      <Image source={require("../../../assets/lists/powered-by-bgg.png")} style={styles.logo} accessibilityIgnoresInvertColors />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: {
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  // The logo's text is dark only, so its copy sits on white.
  logo: {
    width: 110,
    height: 36,
    borderRadius: 8,
  },
  pressed: {
    opacity: 0.7,
  },
});
