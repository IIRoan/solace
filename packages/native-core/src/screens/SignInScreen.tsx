import { createAuthScreenStyles } from "./auth-screen-styles";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
  type ViewStyle,
  type TextInputInstance,
} from "react-native";
import { Link } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { createLogger } from "@workspace/logger";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { AUTH_SIGN_UP_ROUTE } from "@workspace/native-core/lib/auth-routing";
import { resolvePasskeyAutoPromptAction } from "@workspace/native-core/lib/passkey-step-up-prompt";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { ThemeToggle } from "@workspace/native-core/components/ThemeToggle";
import { AppInformationLinks } from "@workspace/native-core/components/AppInformationLinks";
import { PasswordInput } from "@workspace/native-core/components/auth/PasswordInput";
import { RecoverAccountSheet } from "@workspace/native-core/components/auth/RecoverAccountSheet";
import { announce, useAnnounce } from "@workspace/native-core/hooks/use-announce";
import type { ThemeTokens } from "@workspace/design-tokens";

const log = createLogger("auth:sign-in");

function validateEmail(value: string): string | null {
  if (!value.trim()) return "Email is required";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    return "Please enter a valid email address";
  }
  return null;
}

function validatePassword(password: string): string | null {
  if (!password) return "Password is required";
  return null;
}

type SignInErrors = {
  email: string | null;
  password: string | null;
  server: string | null;
};

const NO_ERRORS: SignInErrors = { email: null, password: null, server: null };

export function SignInScreen() {
  const { signIn, requiresPasskeyStepUp, completePasskeyStepUp, signInNotice } =
    useAuth();
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<SignInErrors>(NO_ERRORS);
  const [pending, setPending] = useState<"sign-in" | "passkey" | null>(null);
  const [recovery, setRecovery] = useState({ visible: false, lostPasskey: false });
  const hasStartedPasskeyPromptRef = useRef(false);
  const signInInFlightRef = useRef(false);

  const passwordRef = useRef<TextInputInstance>(null);

  const handleSignIn = useCallback(async () => {
    const eErr = validateEmail(email);
    const pErr = validatePassword(password);

    setErrors({ email: eErr, password: pErr, server: null });
    if (eErr || pErr) {
      announce([eErr, pErr].filter(Boolean).join(". "));
      log.warn("Sign-in validation failed", {
        emailError: eErr,
        passwordError: pErr,
      });
      return;
    }

    log.info("Attempting email sign-in");
    setPending("sign-in");
    signInInFlightRef.current = true;
    try {
      const result = await signIn(email.trim(), password);
      log.ok("Sign-in successful");
      if (result.requiresPasskeyStepUp) {
        setErrors({
          ...NO_ERRORS,
          server:
            "Password accepted, but passkeys are unavailable on this device. Sign in from a device that can verify your passkey.",
        });
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Sign-in failed. Please check your credentials.";
      log.error("Sign-in failed", {
        errorName: err instanceof Error ? err.name : typeof err,
      });
      setErrors({ ...NO_ERRORS, server: message });
    } finally {
      signInInFlightRef.current = false;
      setPending(null);
    }
  }, [email, password, signIn]);

  const handleVerifyPasskey = useCallback(async () => {
    hasStartedPasskeyPromptRef.current = true;
    setErrors(NO_ERRORS);
    setPending("passkey");
    try {
      await completePasskeyStepUp();
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Passkey verification failed. Please try again.";
      log.error("Passkey verification failed", {
        errorName: err instanceof Error ? err.name : typeof err,
      });
      setErrors({ ...NO_ERRORS, server: message });
    } finally {
      setPending(null);
    }
  }, [completePasskeyStepUp]);

  // The step-up flag comes from the auth provider; a password sign-in on this screen handles its own step-up.
  useEffect(() => {
    const action = resolvePasskeyAutoPromptAction({
      requiresPasskeyStepUp,
      isPasswordSignInInFlight: signInInFlightRef.current,
      hasStartedPrompt: hasStartedPasskeyPromptRef.current,
    });

    if (action === "skip") {
      return;
    }

    hasStartedPasskeyPromptRef.current = true;
    if (action === "prompt") {
      handleVerifyPasskey().catch(() => undefined);
    }
  }, [handleVerifyPasskey, requiresPasskeyStepUp]);

  const isLoading = pending !== null;
  const serverError = errors.server ?? signInNotice;
  useAnnounce(serverError);

  const title = requiresPasskeyStepUp ? "Verify your passkey" : "Welcome back";
  const subtitle = requiresPasskeyStepUp
    ? "This device still needs to verify a passkey registered on another device."
    : "Sign in with your email and password.";

  return (
    <SafeAreaView style={styles.flex} edges={["top"]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View style={styles.topBar}>
          <ThemeToggle />
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.container}>
            <View style={styles.header}>
              <Text style={styles.appName}>Solace</Text>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>

            {serverError ? (
              <View style={styles.serverErrorContainer}>
                <Text
                  style={styles.serverErrorText}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {serverError}
                </Text>
              </View>
            ) : null}

            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Email</Text>
              <TextInput
                style={[styles.input, errors.email && styles.inputError]}
                placeholder="you@example.com"
                placeholderTextColor={theme.colors.mutedForeground}
                value={email}
                onChangeText={(text) => {
                  setEmail(text);
                  if (errors.email) setErrors({ ...errors, email: null });
                }}
                autoCapitalize="none"
                autoComplete="email"
                autoCorrect={false}
                inputMode="email"
                keyboardType="email-address"
                textContentType="emailAddress"
                returnKeyType="next"
                onSubmitEditing={() => passwordRef.current?.focus()}
                editable={!isLoading}
                accessibilityLabel="Email address"
                testID="sign-in-email"
                accessibilityHint="Enter your email address"
              />
              {errors.email ? (
                <Text
                  style={styles.fieldError}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {errors.email}
                </Text>
              ) : null}
            </View>

            <View style={styles.fieldContainer}>
              <View style={styles.inlineLabelRow}>
                <Text style={styles.label}>Password</Text>
                <Pressable
                  onPress={() => setRecovery({ visible: true, lostPasskey: false })}
                  accessibilityRole="button"
                  accessibilityLabel="Forgot password"
                  hitSlop={12}
                >
                  <Text style={styles.inlineLink}>Forgot password?</Text>
                </Pressable>
              </View>
              <PasswordInput
                ref={passwordRef}
                invalid={errors.password !== null}
                placeholder="Enter your password"
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (errors.password) setErrors({ ...errors, password: null });
                }}
                autoComplete="password"
                textContentType="password"
                returnKeyType="done"
                onSubmitEditing={handleSignIn}
                editable={!isLoading}
                accessibilityLabel="Password"
                testID="sign-in-password"
                accessibilityHint="Enter your password"
              />
              {errors.password ? (
                <Text
                  style={styles.fieldError}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {errors.password}
                </Text>
              ) : null}
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.primaryButtonPressed,
                isLoading && styles.buttonDisabled,
              ]}
              onPress={handleSignIn}
              disabled={isLoading}
              accessibilityRole="button"
              accessibilityLabel="Sign in"
              accessibilityState={{ disabled: isLoading }}
            >
              {pending === "sign-in" ? (
                <ActivityIndicator color={theme.colors.primaryForeground} />
              ) : (
                <Text style={styles.primaryButtonText}>Sign in</Text>
              )}
            </Pressable>

            {requiresPasskeyStepUp ? (
              <Pressable
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && styles.secondaryButtonPressed,
                  isLoading && styles.buttonDisabled,
                ]}
                onPress={() => {
                  handleVerifyPasskey().catch(() => undefined);
                }}
                disabled={isLoading}
                accessibilityRole="button"
                accessibilityLabel="Use passkey"
                accessibilityState={{ disabled: isLoading }}
              >
                {pending === "passkey" ? (
                  <ActivityIndicator color={theme.colors.foreground} />
                ) : (
                  <Text style={styles.secondaryButtonText}>Use passkey</Text>
                )}
              </Pressable>
            ) : null}

            {requiresPasskeyStepUp ? (
              <Pressable
                style={styles.recoveryLink}
                onPress={() => setRecovery({ visible: true, lostPasskey: true })}
                accessibilityRole="button"
                accessibilityLabel="Lost your passkey? Use your recovery kit"
              >
                <Text style={styles.inlineLink}>
                  Lost your passkey? Use your recovery kit
                </Text>
              </Pressable>
            ) : null}

            <View style={styles.footer}>
              <Text style={styles.footerText}>Don&apos;t have an account? </Text>
              <Link href={AUTH_SIGN_UP_ROUTE} asChild>
                <Pressable accessibilityRole="link" hitSlop={12}>
                  <Text style={styles.footerLink}>Sign up</Text>
                </Pressable>
              </Link>
            </View>
            <AppInformationLinks />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      <RecoverAccountSheet
        visible={recovery.visible}
        initialEmail={email.trim()}
        lostPasskey={recovery.lostPasskey}
        onDismiss={() => setRecovery((current) => ({ ...current, visible: false }))}
      />
    </SafeAreaView>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    inlineLabelRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      marginBottom: theme.spacing["1"],
    },
    secondaryButton: {
      backgroundColor: theme.colors.background,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing["3"],
      alignItems: "center" as const,
      justifyContent: "center" as const,
      minHeight: 48,
      marginTop: theme.spacing["3"],
    },
    secondaryButtonPressed: {
      opacity: 0.85,
    },
    recoveryLink: {
      alignItems: "center" as const,
      justifyContent: "center" as const,
      minHeight: 44,
      marginTop: theme.spacing["2"],
    },
    footer: {
      flexDirection: "row" as const,
      justifyContent: "center" as const,
      alignItems: "center" as const,
      marginTop: theme.spacing["6"],
      flexWrap: "wrap" as const,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    inlineLink: {
      fontSize: theme.typography.fontSize.xs.size,
      lineHeight: theme.typography.fontSize.xs.lineHeight,
      fontWeight: theme.typography.fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.primaryBase,
    },
    secondaryButtonText: {
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
  } satisfies Record<string, TextStyle>;

  return {
    ...createAuthScreenStyles(theme),
    ...StyleSheet.create(view),
    ...StyleSheet.create(text),
  };
}
