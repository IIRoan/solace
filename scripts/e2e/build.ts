/** Build, fingerprint, refresh and restore the isolated native E2E binaries. */
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { APPS, type AppName, directory, extract, glob, host, REPO } from "./common.ts";

const PLATFORMS = ["ios", "android"] as const;
type Platform = (typeof PLATFORMS)[number];

const XCODE_RELEASE = ["-configuration", "Release", "-sdk", "iphonesimulator", "-destination", "generic/platform=iOS Simulator"];
const XCODE_SETTINGS = [
  "CODE_SIGN_IDENTITY=-",
  "CODE_SIGN_STYLE=Manual",
  "DEVELOPMENT_TEAM=",
  "PROVISIONING_PROFILE_SPECIFIER=",
  "ONLY_ACTIVE_ARCH=YES",
  // The generic destination builds every simulator architecture, but the journeys run on this host's alone.
  `ARCHS=${process.arch === "arm64" ? "arm64" : "x86_64"}`,
];
const ANDROID_RELEASE = ["assembleRelease", "-PreactNativeArchitectures=x86_64"];
const GRADLE_OPTS = '-Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g" -Dorg.gradle.daemon=false';
const EMBED_OPTIONS = ["--dev", "false", "--reset-cache", "--minify", "false"];
const ANDROID_BUNDLE = "assets/index.android.bundle";
// Expo's template signs release builds with its debug keystore and these fixed credentials.
const ANDROID_SIGNING = ["--ks-pass", "pass:android", "--ks-key-alias", "androiddebugkey", "--key-pass", "pass:android"];

const projectOf = (app: AppName) => join(REPO, `apps/native-${app}`);

function only(pattern: string, cwd: string, product: string): string {
  const matches = glob(pattern, cwd, false);
  if (matches.length !== 1) throw new Error(`Expected one ${product}`);
  return matches[0];
}

function copyApp(from: string, to: string): void {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

// Bump the native cache key's version in native-e2e-build.yml when what a layer holds changes.
export function keepNativeLayer(project: string, built: string, app: AppName): void {
  // The bytecode must come from the hermesc this app's Hermes VM was built with, or launch fails.
  const [hermesc] = glob("**/destroot/bin/hermesc", join(project, "ios/Pods/hermes-engine"), false);
  if (!hermesc) throw new Error("The iOS build has no hermesc to cache with its native layer");
  const layer = join(directory(), `native/${app}`);
  copyApp(built, join(layer, `${app}.app`));
  copyFileSync(hermesc, join(layer, "hermesc"));
}

function buildIos(app: AppName, project: string, binaries: string): void {
  const ios = join(project, "ios");
  host.run(["pod", "install"], { cwd: ios });
  const workspace = only("*.xcworkspace", ios, "generated iOS workspace");
  const derived = join(directory(), `private/build-${app}`);
  const target = ["-workspace", workspace, "-scheme", basename(workspace, ".xcworkspace"), "-derivedDataPath", derived];
  host.run(["xcodebuild", ...target, ...XCODE_RELEASE, ...XCODE_SETTINGS, "-quiet"], { cwd: project });
  const built = only("*.app", join(derived, "Build/Products/Release-iphonesimulator"), "release simulator app");
  copyApp(built, join(binaries, `${app}.app`));
  keepNativeLayer(project, built, app);
}

function buildAndroid(app: AppName, project: string, binaries: string): void {
  const cwd = join(project, "android");
  const command = [join(cwd, "gradlew"), ...ANDROID_RELEASE, "--max-workers=2"];
  host.run(command, { cwd, env: { ...process.env, GRADLE_OPTS } });
  const built = only("*.apk", join(cwd, "app/build/outputs/apk/release"), "release APK");
  copyFileSync(built, join(binaries, `${app}.apk`));
  keepAndroidLayer(project, built, app);
}

/** File hashes of the images and raw files Metro emits, which the APK holds as compiled resources. */
function resourceHashes(folder: string): Record<string, string> {
  const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  return Object.fromEntries(glob("**/*", folder).map((path) => [relative(folder, path), hash(path)]));
}

export function keepAndroidLayer(project: string, apk: string, app: AppName): void {
  const layer = join(directory(), `native/${app}`);
  rmSync(layer, { recursive: true, force: true });
  mkdirSync(layer, { recursive: true });
  // As on iOS, the bytecode must come from the hermesc the release build used.
  const reactNative = require.resolve("react-native/package.json", { paths: [project] });
  const compiler = dirname(require.resolve("hermes-compiler/package.json", { paths: [reactNative] }));
  copyFileSync(join(compiler, "hermesc/linux64-bin/hermesc"), join(layer, "hermesc"));
  copyFileSync(apk, join(layer, `${app}.apk`));
  copyFileSync(join(project, "android/app/debug.keystore"), join(layer, "debug.keystore"));
  const resources = resourceHashes(join(project, "android/app/build/generated/res/react/release"));
  writeFileSync(join(layer, "resources.json"), JSON.stringify(resources));
}

function buildTool(name: string): string {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "";
  const versions = glob("*", join(sdk, "build-tools"), false).sort((a, b) => Bun.semver.order(basename(a), basename(b)));
  if (versions.length === 0) throw new Error("The Android SDK has no build-tools");
  return join(versions.at(-1) ?? "", name);
}

function build(platform: Platform, apps: readonly AppName[]): void {
  const binaries = join(directory(), "binaries");
  mkdirSync(binaries, { recursive: true });
  for (const app of apps) {
    const project = projectOf(app);
    host.run(["bun", "x", "--no-install", "expo", "prebuild", "--platform", platform, "--clean", "--no-install"], { cwd: project });
    (platform === "ios" ? buildIos : buildAndroid)(app, project, binaries);
    console.log(`Built ${app}: release ${platform} binary against the isolated loopback API`);
  }
}

/** Expo's native fingerprint with the settings this script compiles with, so only native changes compile the app again. */
function fingerprint(platform: Platform, app: AppName): string {
  const cwd = projectOf(app);
  const cli = require.resolve("expo-updates/bin/cli.js", { paths: [cwd] });
  const expo: unknown = JSON.parse(host.output([process.execPath, cli, "fingerprint:generate", "--platform", platform], { cwd })).hash;
  if (typeof expo !== "string" || !/^[0-9a-f]{40}$/.test(expo)) throw new Error("Expo returned no native fingerprint");
  const settings = platform === "ios" ? [...XCODE_RELEASE, ...XCODE_SETTINGS, process.env.DEVELOPER_DIR ?? ""] : ANDROID_RELEASE;
  return createHash("sha1").update(JSON.stringify([expo, settings])).digest("hex");
}

/** Bundle the app's JavaScript into `bundle` and its assets into `assets` with the options the release build uses. */
function embed(app: AppName, platform: Platform, bundle: string, assets: string): void {
  const cwd = projectOf(app);
  const resolved = host.output([process.execPath, "-e", "require('expo/scripts/resolveAppEntry')", cwd, platform, "absolute"], { cwd });
  const entry = resolved.split("\n").at(-1) ?? "";
  const paths = ["--entry-file", entry, "--bundle-output", bundle, "--assets-dest", assets];
  host.run(["bun", "x", "--no-install", "expo", "export:embed", ...paths, "--platform", platform, ...EMBED_OPTIONS], { cwd });
}

/** Rebuild only the Hermes bundle and assets into the cached native app, as Expo's Xcode bundle phase does. */
function refreshIos(app: AppName, layer: string, staging: string): void {
  const target = join(directory(), `binaries/${app}.app`);
  copyApp(join(layer, `${app}.app`), target);
  const source = join(staging, "main.jsbundle");
  embed(app, "ios", source, target);
  host.run([join(layer, "hermesc"), "-emit-binary", "-O", "-out", join(target, "main.jsbundle"), source]);
  const signing = ["--sign", "-", "--preserve-metadata=identifier,entitlements,flags", "--timestamp=none"];
  host.run(["codesign", "--force", ...signing, target]);
}

/** Swap the Hermes bundle inside the cached APK; changed images need compiled resources, so they rebuild the APK. */
function refreshAndroid(app: AppName, layer: string, staging: string): void {
  const source = join(staging, "index.android.bundle");
  const resources = join(staging, "res");
  embed(app, "android", source, resources);
  const cached: unknown = JSON.parse(readFileSync(join(layer, "resources.json"), "utf8"));
  if (!Bun.deepEquals(resourceHashes(resources), cached)) {
    console.log(`Images in ${app} changed, so the APK is rebuilt`);
    build("android", [app]);
    return;
  }
  const compiled = join(staging, "apk", ANDROID_BUNDLE);
  mkdirSync(dirname(compiled), { recursive: true });
  host.run([join(layer, "hermesc"), "-w", "-emit-binary", "-max-diagnostic-width=80", "-O", "-out", compiled, source]);
  // Rewriting the archive drops the old APK signing block; apksigner signs the result again.
  const unsigned = join(staging, "unsigned.apk");
  copyFileSync(join(layer, `${app}.apk`), unsigned);
  host.run(["zip", "-q", "-d", unsigned, ANDROID_BUNDLE]);
  host.run(["zip", "-q", "-0", unsigned, ANDROID_BUNDLE], { cwd: join(staging, "apk") });
  const aligned = join(staging, "aligned.apk");
  host.run([buildTool("zipalign"), "-f", "-P", "16", "4", unsigned, aligned]);
  const target = join(directory(), `binaries/${app}.apk`);
  host.run([buildTool("apksigner"), "sign", "--ks", join(layer, "debug.keystore"), ...ANDROID_SIGNING, "--out", target, aligned]);
}

export function refreshJavascript(platform: Platform, app: AppName): void {
  const layer = join(directory(), `native/${app}`);
  const staging = join(directory(), `private/bundle-${app}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  mkdirSync(join(directory(), "binaries"), { recursive: true });
  (platform === "ios" ? refreshIos : refreshAndroid)(app, layer, staging);
  console.log(`Refreshed ${app}: new JavaScript bundle in the cached native ${platform} app`);
}

export function restoreBinaries(platform: Platform): void {
  const binaries = join(directory(), "binaries");
  const archives = glob("*.tar.gz", join(directory(), "private/binary-archives"));
  if (archives.length === 0) throw new Error("No native build archives were downloaded");
  for (const archive of archives) extract(archive, binaries);
  const extension = platform === "ios" ? "app" : "apk";
  if (!APPS.every((app) => existsSync(join(binaries, `${app}.${extension}`)))) {
    throw new Error("The native build did not produce both Calendar and Mail");
  }
}

function choose<T extends string>(choices: readonly T[], value: string | undefined, message: string): T {
  const choice = choices.find((candidate) => candidate === value);
  if (!choice) throw new Error(message);
  return choice;
}

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2);
  if (command === "fingerprint") {
    const message = "Choose a platform and calendar or mail to fingerprint";
    console.log(fingerprint(choose(PLATFORMS, first, message), choose(APPS, second, message)));
  } else if (command === "refresh") {
    const message = "Choose a platform and calendar or mail to refresh";
    refreshJavascript(choose(PLATFORMS, first, message), choose(APPS, second, message));
  } else if (command === "restore") {
    restoreBinaries(choose(PLATFORMS, first, "Choose the ios or android archives to restore"));
  } else {
    const platform = choose(PLATFORMS, command, "Choose ios, android or restore");
    build(platform, first === undefined ? APPS : [choose(APPS, first, "Choose calendar or mail")]);
  }
}
