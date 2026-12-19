/** Uploads an internal .apk to R2. */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  getArg,
  publishOptions,
  releaseKeys,
  type ReleaseApp,
} from "./install-artifacts";
import { createClient, pruneReleaseArtifacts } from "./r2";

const USAGE =
  "Usage: publish-android --profile <development|preview|testing> --apk <path> [--out-dir <dir>]";

function parseArgs(argv: string[]) {
  const { profile, outDir } = publishOptions(argv);
  const apkPath = getArg(argv, "--apk");
  if (!apkPath) {
    throw new Error(USAGE);
  }
  return { profile, apkPath, outDir };
}

export async function publishAndroid(app: ReleaseApp): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const keys = releaseKeys(app, args.profile);
  const client = createClient();

  const apkFile = Bun.file(args.apkPath);
  if (!(await apkFile.exists())) {
    throw new Error(`APK not found: ${args.apkPath}`);
  }
  await client.write(keys.apk, apkFile, {
    type: "application/vnd.android.package-archive",
  });

  const remainingApks = await pruneReleaseArtifacts(client, app, "apk");

  const result = {
    profile: args.profile,
    platform: "android",
    artifact: basename(args.apkPath),
    apkKey: keys.apk,
    remainingApks,
  };
  mkdirSync(args.outDir, { recursive: true });
  writeFileSync(
    join(args.outDir, "publish-android.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
