/** Start booting an isolated iOS simulator or Android emulator, then install both test apps once it is ready. */
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

import { APPS, directory, host, spawnManaged, unpack } from "./common.ts";

const ANDROID_IMAGE = "system-images;android-36;google_apis;x86_64";
const ANDROID_DEVICE = "emulator-5580";
const EMULATOR_OPTIONS =
  "-avd solace-e2e -port 5580 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader " +
  "-memory 4096 -cores 2 -camera-back none -camera-front none";

type DeviceType = { name: string; identifier: string };
type Runtime = { version: string; identifier: string; isAvailable?: boolean; supportedDeviceTypes?: DeviceType[] };

function saveDevice(id: string, platform: "ios" | "android"): void {
  writeFileSync(join(directory(), "private/device.json"), JSON.stringify({ id, platform }));
}

export function startIos(): void {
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
  // Booted headless, the runner never draws its screen; the setting covers a Simulator opened by hand.
  host.run(["defaults", "write", "com.apple.iphonesimulator", "ConnectHardwareKeyboard", "-bool", "false"]);
  host.run(["xcrun", "simctl", "boot", device]);
}

function finishIos(device: string): void {
  host.run(["xcrun", "simctl", "bootstatus", device, "-b"]);
  host.run(["xcrun", "simctl", "ui", device, "appearance", "light"]);
  for (const app of APPS) host.run(["xcrun", "simctl", "install", device, join(directory(), `binaries/${app}.app`)]);
}

async function startAndroid(): Promise<void> {
  for (const port of [5580, 5581]) {
    // An emulator replaced after a broken shard can hold its ports for a few seconds after it is told to stop.
    for (let attempt = 1; ; attempt++) {
      const probe = net.createServer().listen(port, "127.0.0.1");
      try {
        await once(probe, "listening");
        probe.close();
        break;
      } catch (error) {
        if (attempt === 30) throw error;
        await Bun.sleep(1000);
      }
    }
  }
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "";
  const tools = join(sdk, "cmdline-tools/latest/bin");
  const install = [join(tools, "sdkmanager"), ANDROID_IMAGE, "platform-tools", "emulator"];
  try {
    host.run(install, { stdout: "ignore" });
  } catch {
    // A download cut short leaves an unreadable system image zip, which a second run fetches again.
    host.run(install, { stdout: "ignore" });
  }
  const home = join(directory(), "private/android");
  const env = { ...process.env, ANDROID_AVD_HOME: join(home, "avd"), ANDROID_USER_HOME: home };
  mkdirSync(env.ANDROID_AVD_HOME, { recursive: true });
  const avd = ["--name", "solace-e2e", "--package", ANDROID_IMAGE, "--device", "pixel_6"];
  host.run([join(tools, "avdmanager"), "create", "avd", "--force", ...avd], { input: "no\n", env });
  spawnManaged("emulator", [join(sdk, "emulator/emulator"), ...EMULATOR_OPTIONS.split(" ")], env);
  saveDevice(ANDROID_DEVICE, "android");
}

/** Android draws its "isn't responding" dialogs over the app under test, and a loaded runner hangs System UI while it boots. */
export function hideErrorDialogs(adb: (...args: string[]) => string[]): void {
  host.run(adb("shell", "settings", "put", "global", "hide_error_dialogs", "1"));
  const windows = host.attempt(adb("shell", "dumpsys", "window", "windows")).stdout;
  // Only a dotted package name: Android's own "system" process would match half the device.
  const hung = new Set([...windows.matchAll(/Application Not Responding: (\w+(?:\.\w+)+)/g)].map((match) => match[1]));
  for (const name of hung) {
    console.log(`Ending ${name}, whose "isn't responding" dialog is open`);
    // The setting only stops new dialogs: one already open closes when its process ends, and Android restarts System UI.
    host.attempt(adb("shell", "su", "0", "pkill", "-9", "-f", name));
  }
}

async function finishAndroid(): Promise<void> {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "";
  const adb = (...args: string[]) => [join(sdk, "platform-tools/adb"), "-s", ANDROID_DEVICE, ...args];
  const { pid }: { pid: number } = JSON.parse(readFileSync(join(directory(), "private/emulator.process.json"), "utf8"));
  const deadline = Date.now() + 240_000;
  while (host.attempt(adb("shell", "getprop", "sys.boot_completed")).stdout.trim() !== "1") {
    if (!host.processArguments(pid)) {
      const log = readFileSync(join(directory(), "private/emulator.log"), "utf8").split("\n").slice(-80);
      console.log(log.filter((line) => /\b(ERROR|FATAL|PANIC)\s*[|:]/.test(line)).join("\n"));
      throw new Error("The isolated Android emulator exited");
    }
    if (Date.now() > deadline) throw new Error("Android emulator did not boot");
    await Bun.sleep(2000);
  }
  hideErrorDialogs(adb);
  for (const scale of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) {
    host.run(adb("shell", "settings", "put", "global", scale, "1"));
  }
  // Maestro reads rendered mail through accessibility as the reader switches WebViews.
  host.run(adb("shell", "echo '_ --force-renderer-accessibility=complete' > /data/local/tmp/webview-command-line"));
  for (const port of [4001, 59000]) host.run(adb("reverse", `tcp:${port}`, `tcp:${port}`));
  for (const app of APPS) host.run(adb("install", "-r", join(directory(), `binaries/${app}.apk`)));
}

export async function startDevice(platform: string): Promise<void> {
  mkdirSync(join(directory(), "private"), { recursive: true });
  if (platform === "ios") startIos();
  else await startAndroid();
}

export async function finishDevice(platform: string): Promise<void> {
  writeFileSync(join(directory(), "private/maestro-path"), unpack("maestro", "maestro"));
  if (platform === "ios") finishIos(JSON.parse(readFileSync(join(directory(), "private/device.json"), "utf8")).id);
  else await finishAndroid();
}

if (import.meta.main) {
  const [command, platform = command] = process.argv.slice(2);
  await (command === "start" ? startDevice(platform) : finishDevice(platform));
}
