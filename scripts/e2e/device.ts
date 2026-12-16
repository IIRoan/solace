/** Boot an isolated iOS simulator or Android emulator and install both test apps. */
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

import { APPS, directory, host, spawnManaged, unpack } from "./common.ts";

const ANDROID_IMAGE = "system-images;android-36;google_apis;x86_64";
const EMULATOR_OPTIONS =
  "-avd solace-e2e -port 5580 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader " +
  "-memory 2048 -cores 2 -camera-back none -camera-front none";

type DeviceType = { name: string; identifier: string };
type Runtime = { version: string; identifier: string; isAvailable?: boolean; supportedDeviceTypes?: DeviceType[] };

function saveDevice(id: string, platform: "ios" | "android"): void {
  writeFileSync(join(directory(), "private/device.json"), JSON.stringify({ id, platform }));
}

export function ios(): void {
  const developer = process.env.DEVELOPER_DIR || host.output(["xcode-select", "-p"]);
  const simulator = join(developer, "Applications/Simulator.app");
  const available: { runtimes: Runtime[]; devicetypes: DeviceType[] } = JSON.parse(host.output(["xcrun", "simctl", "list", "-j"]));
  const requested = process.env.SOLACE_E2E_IOS_RUNTIME;
  const [runtime] = available.runtimes
    .filter(({ identifier, isAvailable }) => isAvailable && identifier.includes(".SimRuntime.iOS-"))
    .filter(({ version }) => !requested || `${version}.`.startsWith(`${requested}.`))
    .sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }));
  if (!runtime) throw new Error("The configured iOS simulator runtime is not installed");
  const phones = (runtime.supportedDeviceTypes ?? available.devicetypes).filter(({ name }) => name.startsWith("iPhone"));
  const named = (name: string) => phones.find((phone) => phone.name === name);
  const model = named("iPhone 17 Pro Max") ?? named("iPhone 18 Pro Max") ?? phones[0];
  if (!model) throw new Error(`iOS ${runtime.version} has no supported iPhone simulator model`);
  console.log(`Creating ${model.identifier} on iOS ${runtime.version}`);
  const device = host.output(["xcrun", "simctl", "create", "Solace E2E", model.identifier, runtime.identifier]);
  saveDevice(device, "ios");
  host.run(["defaults", "write", "com.apple.iphonesimulator", "ConnectHardwareKeyboard", "-bool", "false"]);
  host.run(["xcrun", "simctl", "boot", device]);
  host.run(["xcrun", "simctl", "bootstatus", device, "-b"]);
  // The swipe-typing introduction can cover the keyboard after the first key is already visible.
  const introduction = ["com.apple.Preferences", "DidShowContinuousPathIntroduction", "-bool", "true"];
  host.run(["xcrun", "simctl", "spawn", device, "defaults", "write", ...introduction]);
  // Xcode 27 replaced Simulator.app with Device Hub; a headless simulator has no host keyboard to disconnect.
  if (existsSync(simulator)) {
    host.run(["open", "-a", simulator, "--args", "-CurrentDeviceUDID", device, "-ConnectHardwareKeyboard", "NO"]);
  }
  host.run(["xcrun", "simctl", "ui", device, "appearance", "light"]);
  for (const app of APPS) host.run(["xcrun", "simctl", "install", device, join(directory(), `binaries/${app}.app`)]);
}

async function android(): Promise<void> {
  for (const port of [5580, 5581]) {
    const probe = net.createServer().listen(port, "127.0.0.1");
    await once(probe, "listening");
    probe.close();
  }
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "";
  const tools = join(sdk, "cmdline-tools/latest/bin");
  host.run([join(tools, "sdkmanager"), ANDROID_IMAGE, "platform-tools", "emulator"], { stdout: "ignore" });
  const home = join(directory(), "private/android");
  const env = { ...process.env, ANDROID_AVD_HOME: join(home, "avd"), ANDROID_USER_HOME: home };
  mkdirSync(env.ANDROID_AVD_HOME, { recursive: true });
  const avd = ["--name", "solace-e2e", "--package", ANDROID_IMAGE, "--device", "pixel_6"];
  host.run([join(tools, "avdmanager"), "create", "avd", "--force", ...avd], { input: "no\n", env });
  const emulator = spawnManaged("emulator", [join(sdk, "emulator/emulator"), ...EMULATOR_OPTIONS.split(" ")], env);

  const device = "emulator-5580";
  const adb = (...args: string[]) => [join(sdk, "platform-tools/adb"), "-s", device, ...args];
  const deadline = Date.now() + 240_000;
  while (host.attempt(adb("shell", "getprop", "sys.boot_completed")).stdout.trim() !== "1") {
    if (emulator.exitCode !== null || emulator.signalCode !== null) {
      const log = readFileSync(join(directory(), "private/emulator.log"), "utf8").split("\n").slice(-80);
      console.log(log.filter((line) => /\b(ERROR|FATAL|PANIC)\s*[|:]/.test(line)).join("\n"));
      throw new Error(`The isolated Android emulator exited with status ${emulator.exitCode ?? emulator.signalCode}`);
    }
    if (Date.now() > deadline) throw new Error("Android emulator did not boot");
    await Bun.sleep(2000);
  }
  saveDevice(device, "android");
  for (const scale of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) {
    host.run(adb("shell", "settings", "put", "global", scale, "1"));
  }
  // Maestro reads rendered mail through accessibility as the reader switches WebViews.
  host.run(adb("shell", "echo '_ --force-renderer-accessibility=complete' > /data/local/tmp/webview-command-line"));
  for (const port of [4001, 59000]) host.run(adb("reverse", `tcp:${port}`, `tcp:${port}`));
  for (const app of APPS) host.run(adb("install", "-r", join(directory(), `binaries/${app}.apk`)));
}

if (import.meta.main) {
  writeFileSync(join(directory(), "private/maestro-path"), unpack("maestro", "maestro"));
  if (process.argv[2] === "ios") ios();
  else await android();
}
