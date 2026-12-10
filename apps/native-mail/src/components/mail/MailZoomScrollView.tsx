import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Platform,
  ScrollView,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

const IOS_MAX_ZOOM = 4;
const ANDROID_MAX_ZOOM = 4;
const ANDROID_MIN_ZOOM = 1;
const ZOOM_SPRING = { damping: 22, stiffness: 240, mass: 0.75 };
const ZOOM_ACTIVE_EPS = 0.02;

type MailZoomScrollViewProps = {
  resetKey: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
};

/** Pinch-zoom body scroller: native UIScrollView zoom on iOS, Reanimated pinch/pan on Android. */
export function MailZoomScrollView(props: MailZoomScrollViewProps) {
  if (Platform.OS === "ios") return <IOSZoomScrollView {...props} />;
  return <AndroidZoomScrollView {...props} />;
}

function IOSZoomScrollView({
  resetKey,
  children,
  style,
  contentContainerStyle,
}: MailZoomScrollViewProps) {
  const scroll = useRef<ScrollViewInstance>(null);
  useLayoutEffect(() => {
    scroll.current?.setNativeProps({ zoomScale: 1 });
    scroll.current?.scrollTo({ x: 0, y: 0, animated: false });
  }, [resetKey]);
  return (
    <ScrollView
      ref={scroll}
      style={style}
      contentContainerStyle={contentContainerStyle}
      maximumZoomScale={IOS_MAX_ZOOM}
      minimumZoomScale={1}
      bouncesZoom
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator
      decelerationRate="normal"
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

function AndroidZoomScrollView({
  resetKey,
  children,
  style,
  contentContainerStyle,
}: MailZoomScrollViewProps) {
  const scroll = useRef<ScrollViewInstance>(null);
  const [zoomed, setZoomedState] = useState({ resetKey, active: false });
  const scrollEnabled = zoomed.resetKey !== resetKey || !zoomed.active;
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTX = useSharedValue(0);
  const savedTY = useSharedValue(0);
  const layoutW = useSharedValue(0);
  const layoutH = useSharedValue(0);
  const originTX = useSharedValue(0);
  const originTY = useSharedValue(0);

  useLayoutEffect(() => {
    cancelAnimation(scale);
    cancelAnimation(translateX);
    cancelAnimation(translateY);
    scale.set(1);
    savedScale.set(1);
    translateX.set(0);
    translateY.set(0);
    savedTX.set(0);
    savedTY.set(0);
    originTX.set(0);
    originTY.set(0);
    scroll.current?.scrollTo({ x: 0, y: 0, animated: false });
  }, [
    resetKey,
    scale,
    savedScale,
    translateX,
    translateY,
    savedTX,
    savedTY,
    originTX,
    originTY,
  ]);

  const setZoomed = (active: boolean) => {
    setZoomedState({ resetKey, active });
  };

  const clampTranslation = (
    nextX: number,
    nextY: number,
    nextScale: number,
  ) => {
    "worklet";
    const maxX = Math.max(0, (layoutW.value * nextScale - layoutW.value) / 2);
    const maxY = Math.max(0, (layoutH.value * nextScale - layoutH.value) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, nextX)),
      y: Math.min(maxY, Math.max(-maxY, nextY)),
    };
  };

  const pinch = Gesture.Pinch()
    .onStart(() => {
      originTX.set(translateX.value);
      originTY.set(translateY.value);
    })
    .onUpdate((e) => {
      const next = Math.min(
        ANDROID_MAX_ZOOM,
        Math.max(ANDROID_MIN_ZOOM * 0.92, savedScale.value * e.scale),
      );
      const focusScale = next / Math.max(savedScale.value, 0.001);
      const nextX = e.focalX - (e.focalX - originTX.value) * focusScale;
      const nextY = e.focalY - (e.focalY - originTY.value) * focusScale;
      const clamped = clampTranslation(nextX, nextY, next);
      scale.set(next);
      translateX.set(clamped.x);
      translateY.set(clamped.y);
    })
    .onEnd(() => {
      if (scale.value < 1) {
        scale.set(withSpring(1, ZOOM_SPRING));
        translateX.set(withSpring(0, ZOOM_SPRING));
        translateY.set(withSpring(0, ZOOM_SPRING));
        savedScale.set(1);
        savedTX.set(0);
        savedTY.set(0);
        scheduleOnRN(setZoomed, false);
        return;
      }

      const capped = Math.min(ANDROID_MAX_ZOOM, scale.value);
      if (capped !== scale.value) {
        scale.set(withSpring(capped, ZOOM_SPRING));
      }
      const clamped = clampTranslation(
        translateX.value,
        translateY.value,
        capped,
      );
      translateX.set(withSpring(clamped.x, ZOOM_SPRING));
      translateY.set(withSpring(clamped.y, ZOOM_SPRING));
      savedScale.set(capped);
      savedTX.set(clamped.x);
      savedTY.set(clamped.y);
      scheduleOnRN(setZoomed, capped > 1 + ZOOM_ACTIVE_EPS);
    });

  const pan = Gesture.Pan()
    .manualActivation(true)
    .onTouchesMove((_, state) => {
      if (scale.value > 1 + ZOOM_ACTIVE_EPS) {
        state.activate();
      } else {
        state.fail();
      }
    })
    .onUpdate((e) => {
      const nextX = savedTX.value + e.translationX;
      const nextY = savedTY.value + e.translationY;
      const clamped = clampTranslation(nextX, nextY, scale.value);
      translateX.set(clamped.x);
      translateY.set(clamped.y);
    })
    .onEnd((e) => {
      const maxX = Math.max(
        0,
        (layoutW.value * scale.value - layoutW.value) / 2,
      );
      const maxY = Math.max(
        0,
        (layoutH.value * scale.value - layoutH.value) / 2,
      );
      translateX.set(
        withDecay({
          velocity: e.velocityX,
          clamp: [-maxX, maxX],
          deceleration: 0.997,
        }),
      );
      translateY.set(
        withDecay(
          {
            velocity: e.velocityY,
            clamp: [-maxY, maxY],
            deceleration: 0.997,
          },
          (finished) => {
            if (finished) {
              savedTX.value = translateX.value;
              savedTY.value = translateY.value;
            }
          },
        ),
      );
      savedTX.set(translateX.value);
      savedTY.set(translateY.value);
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(250)
    .onEnd((e) => {
      if (scale.value > 1 + ZOOM_ACTIVE_EPS) {
        scale.set(withSpring(1, ZOOM_SPRING));
        translateX.set(withSpring(0, ZOOM_SPRING));
        translateY.set(withSpring(0, ZOOM_SPRING));
        savedScale.set(1);
        savedTX.set(0);
        savedTY.set(0);
        scheduleOnRN(setZoomed, false);
        return;
      }

      const target = 2;
      const focusScale = target / Math.max(scale.value, 0.001);
      const nextX = e.x - (e.x - translateX.value) * focusScale;
      const nextY = e.y - (e.y - translateY.value) * focusScale;
      const clamped = clampTranslation(nextX, nextY, target);
      scale.set(withSpring(target, ZOOM_SPRING));
      translateX.set(withSpring(clamped.x, ZOOM_SPRING));
      translateY.set(withSpring(clamped.y, ZOOM_SPRING));
      savedScale.set(target);
      savedTX.set(clamped.x);
      savedTY.set(clamped.y);
      scheduleOnRN(setZoomed, true);
    });

  const composed = Gesture.Simultaneous(
    pinch,
    Gesture.Exclusive(doubleTap, pan),
  );

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <ScrollView
      ref={scroll}
      style={style}
      contentContainerStyle={contentContainerStyle}
      scrollEnabled={scrollEnabled}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator
      decelerationRate="normal"
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled"
      bounces={scrollEnabled}
    >
      <GestureDetector gesture={composed}>
        <Animated.View
          collapsable={false}
          style={animatedStyle}
          onLayout={(e) => {
            layoutW.set(e.nativeEvent.layout.width);
            layoutH.set(e.nativeEvent.layout.height);
          }}
        >
          {children}
        </Animated.View>
      </GestureDetector>
    </ScrollView>
  );
}
