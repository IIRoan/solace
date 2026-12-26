import { createAuthScreenStyles } from "./auth-screen-styles";
import { useCallback, useMemo, useRef, useState } from "react";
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
import { Feather } from "@expo/vector-icons";
import { Link, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { MAX_PASSWORD_LENGTH } from "@workspace/calendar-client/auth-key-fetch";
import { getErrorMessage } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { AUTH_SIGN_IN_ROUTE } from "@workspace/native-core/lib/auth-routing";
import {
  accountApiService,
  inviteApiService,
} from "@workspace/native-core/lib/api";
import {
  INVITE_REQUIRED_MESSAGE,
  claimSignupInvite,
  describeInviteValidation,
  readInviteTokenParam,
} from "@workspace/native-core/lib/invite-signup";
import {
  useInviteTokenValidation,
  useSignupDomain,
} from "@workspace/native-core/hooks/use-signup";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { ThemeToggle } from "@workspace/native-core/components/ThemeToggle";
import { announce, useAnnounce } from "@workspace/native-core/hooks/use-announce";
import type { ThemeTokens } from "@workspace/design-tokens";
import { PasswordInput } from "@workspace/native-core/components/auth/PasswordInput";
import { AppInformationLinks } from "@workspace/native-core/components/AppInformationLinks";

const log = createLogger("auth:sign-up");

function validateName(name: string): string | null {
  if (!name.trim()) return "Name is required";
  if (name.trim().length < 2) return "Name must be at least 2 characters";
  return null;
}

function validateDesiredEmail(email: string): string | null {
  if (!email.trim()) return "Solace email is required";
  if (
    !/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(email.trim().toLowerCase())
  ) {
    return "Use lowercase letters, numbers, dots, underscores, or hyphens";
  }
  return null;
}

function validatePassword(password: string): string | null {
  if (!password) return "Password is required";
  if (password.length < 8) return "Password must be at least 8 characters";
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  }
  return null;
}

export function SignUpScreen() {
  const { signUp } = useAuth();
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const signupDomain = useSignupDomain();
  const { invite } = useLocalSearchParams<{ invite?: string | string[] }>();
  const inviteParam = readInviteTokenParam(invite);

  const [name, setName] = useState("");
  const [desiredEmail, setDesiredEmail] = useState("");
  const [inviteToken, setInviteToken] = useState(inviteParam);
  const [password, setPassword] = useState("");
  const [lastInviteParam, setLastInviteParam] = useState(inviteParam);

  // A new invite deep link can arrive while this screen stays mounted.
  if (inviteParam !== lastInviteParam) {
    setLastInviteParam(inviteParam);
    if (inviteParam) setInviteToken(inviteParam);
  }

  const inviteValidation = useInviteTokenValidation(inviteToken);

  const [nameError, setNameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  useAnnounce(serverError);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const emailRef = useRef<TextInputInstance>(null);
  const inviteRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  const clearErrors = useCallback(() => {
    setNameError(null);
    setEmailError(null);
    setInviteError(null);
    setPasswordError(null);
    setServerError(null);
  }, []);

  const handleSignUp = useCallback(async () => {
    clearErrors();

    const trimmedName = name.trim();
    const normalizedDesiredEmail = desiredEmail.trim().toLowerCase();

    const nErr = validateName(name);
    const eErr = validateDesiredEmail(desiredEmail);
    const iErr = inviteToken.trim()
      ? inviteValidation.status === "invalid"
        ? inviteValidation.reason
        : null
      : INVITE_REQUIRED_MESSAGE;
    const pErr = validatePassword(password);

    if (nErr) setNameError(nErr);
    if (eErr) setEmailError(eErr);
    if (iErr) setInviteError(iErr);
    if (pErr) setPasswordError(pErr);
    if (nErr || eErr || iErr || pErr) {
      announce([nErr, eErr, iErr, pErr].filter(Boolean).join(". "));
      log.warn("Sign-up validation failed", {
        nameError: nErr,
        emailError: eErr,
        inviteError: iErr,
        passwordError: pErr,
      });
      return;
    }

    log.info("Attempting sign-up");
    setIsSubmitting(true);
    try {
      const availability = await accountApiService.checkEmailAvailability(
        normalizedDesiredEmail,
      );

      if (!availability.available) {
        setEmailError(availability.message);
        announce(availability.message);
        return;
      }

      const claim = await claimSignupInvite(
        inviteApiService,
        inviteToken,
        availability.normalizedEmail,
      );
      if (!claim.ok) {
        setInviteError(claim.error);
        announce(claim.error);
        return;
      }

      await signUp(trimmedName, availability.normalizedEmail, password);
      log.ok("Sign-up successful");
    } catch (err: unknown) {
      const message = getErrorMessage(err, "Sign-up failed. Please try again.");
      log.error("Sign-up failed", {
        errorName: err instanceof Error ? err.name : typeof err,
      });
      setServerError(message);
    } finally {
      setIsSubmitting(false);
    }
  }, [
    clearErrors,
    desiredEmail,
    inviteToken,
    inviteValidation,
    name,
    password,
    signUp,
  ]);

  const inviteMessage = inviteError ?? describeInviteValidation(inviteValidation);
  const isInviteChecked =
    inviteValidation.status === "valid" || inviteValidation.status === "invalid";
  // A refused submit announces its own errors.
  useAnnounce(isInviteChecked && !inviteError ? inviteMessage : null);
  const inviteMessageStyle =
    inviteError || inviteValidation.status === "invalid"
      ? styles.fieldError
      : inviteValidation.status === "valid"
        ? styles.fieldSuccess
        : styles.fieldHint;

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
              <Text style={styles.title}>Create your account</Text>
              <Text style={styles.subtitle}>
                Choose your @{signupDomain} Solace email and password. Your
                Solace email becomes your account address, and this password
                also protects your encrypted data.
              </Text>
            </View>

            {serverError && (
              <View style={styles.serverErrorContainer}>
                <Text
                  style={styles.serverErrorText}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {serverError}
                </Text>
              </View>
            )}

            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Name</Text>
              <TextInput
                style={[styles.input, nameError && styles.inputError]}
                testID="sign-up-name"
                placeholder="Your name"
                placeholderTextColor={theme.colors.mutedForeground}
                value={name}
                onChangeText={(text) => {
                  setName(text);
                  if (nameError) setNameError(null);
                }}
                autoCapitalize="words"
                autoComplete="name"
                autoCorrect={false}
                textContentType="name"
                returnKeyType="next"
                onSubmitEditing={() => emailRef.current?.focus()}
                editable={!isSubmitting}
                accessibilityLabel="Full name"
                accessibilityHint="Enter your full name"
              />
              {nameError && (
                <Text
                  style={styles.fieldError}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {nameError}
                </Text>
              )}
            </View>

            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Solace email</Text>
              <View
                style={[
                  styles.inputWithSuffix,
                  emailError && styles.inputError,
                ]}
              >
                <TextInput
                  ref={emailRef}
                  style={styles.inputInner}
                  testID="sign-up-email"
                  placeholder="your-name"
                  placeholderTextColor={theme.colors.mutedForeground}
                  value={desiredEmail}
                  onChangeText={(text) => {
                    setDesiredEmail(text);
                    if (emailError) setEmailError(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="next"
                  onSubmitEditing={() => inviteRef.current?.focus()}
                  editable={!isSubmitting}
                  accessibilityLabel="Solace email"
                  accessibilityHint={`Choose the name before @${signupDomain}`}
                />
                <Text style={styles.inputSuffix}>@{signupDomain}</Text>
              </View>
              {emailError && (
                <Text
                  style={styles.fieldError}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {emailError}
                </Text>
              )}
            </View>

            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Invite token</Text>
              <View
                style={[
                  styles.inputWithSuffix,
                  (inviteError || inviteValidation.status === "invalid") &&
                    styles.inputError,
                ]}
              >
                <TextInput
                  ref={inviteRef}
                  style={styles.inputInner}
                  testID="sign-up-invite"
                  placeholder="Paste your invite token"
                  placeholderTextColor={theme.colors.mutedForeground}
                  value={inviteToken}
                  onChangeText={(text) => {
                    setInviteToken(text);
                    if (inviteError) setInviteError(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  returnKeyType="next"
                  onSubmitEditing={() => passwordRef.current?.focus()}
                  editable={!isSubmitting}
                  accessibilityLabel="Invite token"
                  accessibilityHint="Paste the invite token shared with you"
                />
                <View style={styles.inputStatusIcon}>
                  {inviteValidation.status === "checking" ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.mutedForeground}
                    />
                  ) : inviteValidation.status === "valid" ? (
                    <Feather
                      name="check"
                      size={16}
                      color={theme.colors.primaryBase}
                    />
                  ) : inviteValidation.status === "invalid" ? (
                    <Feather
                      name="x"
                      size={16}
                      color={theme.colors.destructive}
                    />
                  ) : (
                    <Feather
                      name="user-plus"
                      size={16}
                      color={theme.colors.mutedForeground}
                    />
                  )}
                </View>
              </View>
              <Text
                style={inviteMessageStyle}
                accessibilityLiveRegion="polite"
              >
                {inviteMessage}
              </Text>
            </View>

            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Password</Text>
              <PasswordInput
                ref={passwordRef}
                testID="sign-up-password"
                invalid={passwordError !== null}
                placeholder="At least 8 characters"
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (passwordError) setPasswordError(null);
                }}
                autoComplete="new-password"
                textContentType="newPassword"
                returnKeyType="done"
                onSubmitEditing={handleSignUp}
                editable={!isSubmitting}
                accessibilityLabel="Password"
                accessibilityHint="Create a password with at least 8 characters"
              />
              {passwordError && (
                <Text
                  style={styles.fieldError}
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                >
                  {passwordError}
                </Text>
              )}
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                pressed && styles.primaryButtonPressed,
                isSubmitting && styles.buttonDisabled,
              ]}
              onPress={handleSignUp}
              disabled={isSubmitting}
              accessibilityRole="button"
              accessibilityLabel="Create account"
              accessibilityState={{ disabled: isSubmitting }}
            >
              {isSubmitting ? (
                <ActivityIndicator color={theme.colors.primaryForeground} />
              ) : (
                <Text style={styles.primaryButtonText}>Create account</Text>
              )}
            </Pressable>

            <View style={styles.footer}>
              <Text style={styles.footerText}>Already have an account? </Text>
              <Link href={AUTH_SIGN_IN_ROUTE} asChild>
                <Pressable accessibilityRole="link" hitSlop={12}>
                  <Text style={styles.footerLink}>Sign in</Text>
                </Pressable>
              </Link>
            </View>
            <AppInformationLinks />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    inputStatusIcon: {
      width: 44,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    footer: {
      flexDirection: "row" as const,
      justifyContent: "center" as const,
      alignItems: "center" as const,
      marginTop: theme.spacing["6"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    inputSuffix: {
      borderLeftWidth: 1,
      borderLeftColor: theme.colors.input,
      paddingHorizontal: theme.spacing["3"],
      paddingVertical: theme.spacing["3"],
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
      backgroundColor: theme.colors.background,
    },
    fieldHint: {
      fontSize: theme.typography.fontSize.xs.size,
      lineHeight: theme.typography.fontSize.xs.lineHeight,
      color: theme.colors.mutedForeground,
      marginTop: theme.spacing["1"],
    },
    fieldSuccess: {
      fontSize: theme.typography.fontSize.xs.size,
      lineHeight: theme.typography.fontSize.xs.lineHeight,
      color: theme.colors.primaryBase,
      marginTop: theme.spacing["1"],
    },
  } satisfies Record<string, TextStyle>;

  return {
    ...createAuthScreenStyles(theme),
    ...StyleSheet.create(view),
    ...StyleSheet.create(text),
  };
}
