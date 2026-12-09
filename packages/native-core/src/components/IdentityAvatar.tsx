import { useMemo, useState } from "react";
import {
  Image,
  PixelRatio,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import {
  isSolaceProfileAvatarUrl,
  resolveSolaceProfileAvatarUrl,
  senderInitial,
  senderKind,
  senderStamp,
} from "@workspace/calendar-core";
import { useSenderLogo } from "../hooks/use-sender-logo";
import { useSolaceProfileImage } from "../hooks/use-solace-profile-image";
import { getAuthHeaders } from "../lib/api";
import { API_BASE_URL } from "../lib/constants";
import { useTheme } from "../providers/ThemeProvider";

/** A profile picture, else a verified brand logo or letter tile for organisations, else a person's stamp. */
export function IdentityAvatar({
  email,
  name,
  src,
  logoDomain,
  size,
  borderRadius,
  style,
  onImageLoadedChange,
}: {
  email?: string | null;
  name?: string | null;
  src?: string | null;
  /** Set only from `senderLogoDomainFor`, so an unverified sender never asks for a logo. */
  logoDomain?: string | null;
  size: number;
  /** The account's own avatar keeps its toolbar shape; senders take the circle or tile. */
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
  onImageLoadedChange?: (loaded: boolean) => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const lookedUp = useSolaceProfileImage(email, { enabled: !src });
  const imageSrc = resolveSolaceProfileAvatarUrl(
    src || lookedUp,
    API_BASE_URL,
    PixelRatio.getPixelSizeForLayoutSize(size),
  );
  const logo = useSenderLogo(imageSrc ? null : logoDomain);
  const label = name || email || "Avatar";
  const tile = !imageSrc && (Boolean(logo) || senderKind(email) === "organization");
  const imageSource = useMemo(() => {
    if (!imageSrc) return null;
    return isSolaceProfileAvatarUrl(imageSrc)
      ? { uri: imageSrc, headers: getAuthHeaders() }
      : { uri: imageSrc };
  }, [imageSrc]);

  // A failure only applies to the src that failed, so a new src starts clean without an effect.
  const failed = imageSrc !== null && failedSrc === imageSrc;
  const boxStyle = [
    {
      width: size,
      height: size,
      borderRadius: borderRadius ?? (tile ? size * 0.3 : size / 2),
      overflow: "hidden" as const,
    },
    style,
  ];

  // The mark stays underneath so a loading or broken picture never shows an empty circle.
  return (
    <View style={boxStyle} accessible accessibilityRole="image" accessibilityLabel={label}>
      <SenderMark
        email={email}
        name={name}
        logo={imageSrc ? null : logo}
        tile={tile}
        size={size}
      />
      {imageSource && !failed ? (
        <Image
          source={imageSource}
          onLoad={() => onImageLoadedChange?.(true)}
          onError={() => {
            setFailedSrc(imageSrc);
            onImageLoadedChange?.(false);
          }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </View>
  );
}

function SenderMark({
  email,
  name,
  logo,
  tile,
  size,
}: {
  email?: string | null;
  name?: string | null;
  logo: string | null | undefined;
  tile: boolean;
  size: number;
}) {
  const { theme } = useTheme();
  if (logo) return <Image source={{ uri: logo }} style={StyleSheet.absoluteFill} />;
  if (tile) {
    return (
      <View
        style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: theme.colors.muted }]}
      >
        <Text
          style={{
            color: theme.colors.mutedForeground,
            fontSize: size * 0.46,
            fontFamily: theme.typography.fontFamily.sans,
            fontWeight: "500",
          }}
        >
          {senderInitial(name, email)}
        </Text>
      </View>
    );
  }
  const stamp = senderStamp(email || name);
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40">
      <Rect width={40} height={40} fill={stamp.ground} />
      <Path d={stamp.path} fill={stamp.ink} transform={`rotate(${stamp.rotation} 20 20)`} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
});
