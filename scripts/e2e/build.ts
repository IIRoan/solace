/** Build, fingerprint, refresh and restore the isolated native E2E binaries. */
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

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
];
const GRADLE_OPTS = '-Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g" -Dorg.gradle.daemon=false';
const EMBED_OPTIONS = ["--platform", "ios", "--dev", "false", "--reset-cache", "--minify", "false"];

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
  const command = [join(cwd, "gradlew"), "assembleRelease", "-PreactNativeArchitectures=x86_64", "--max-workers=2"];
  host.run(command, { cwd, env: { ...process.env, GRADLE_OPTS } });
  const built = only("*.apk", join(cwd, "app/build/outputs/apk/release"), "release APK");
  copyFileSync(built, join(binaries, `${app}.apk`));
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

function fingerprint(platform: Platform, app: AppName): string {
  const cwd = projectOf(app);
  const cli = require.resolve("expo-updates/bin/cli.js", { paths: [cwd] });
  return JSON.parse(host.output([process.execPath, cli, "fingerprint:generate", "--platform", platform], { cwd })).hash;
}

/** Rebuild only the Hermes bundle and assets into the cached native app, as Expo's Xcode bundle phase does. */
export function refreshJavascript(app: AppName): void {
  const cwd = projectOf(app);
  const layer = join(directory(), `native/${app}`);
  const target = join(directory(), `binaries/${app}.app`);
  const staging = join(directory(), `private/bundle-${app}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  copyApp(join(layer, `${app}.app`), target);
  const resolved = host.output([process.execPath, "-e", "require('expo/scripts/resolveAppEntry')", cwd, "ios", "absolute"], { cwd });
  const entry = resolved.split("\n").at(-1) ?? "";
  const source = join(staging, "main.jsbundle");
  const paths = ["--entry-file", entry, "--bundle-output", source, "--assets-dest", target];
  host.run(["bun", "x", "--no-install", "expo", "export:embed", ...paths, ...EMBED_OPTIONS], { cwd });
  host.run([join(layer, "hermesc"), "-emit-binary", "-O", "-out", join(target, "main.jsbundle"), source]);
  const signing = ["--sign", "-", "--preserve-metadata=identifier,entitlements,flags", "--timestamp=none"];
  host.run(["codesign", "--force", ...signing, target]);
  console.log(`Refreshed ${app}: new JavaScript bundle in the cached native app`);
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
    refreshJavascript(choose(APPS, first, "Choose calendar or mail to refresh"));
  } else if (command === "restore") {
    restoreBinaries(choose(PLATFORMS, first, "Choose the ios or android archives to restore"));
  } else {
    const platform = choose(PLATFORMS, command, "Choose ios, android or restore");
    build(platform, first === undefined ? APPS : [choose(APPS, first, "Choose calendar or mail")]);
  }
}
