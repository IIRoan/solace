/** Uploads an ad-hoc .ipa plus its OTA install manifest to R2. */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  buildManifestPlist,
  getArg,
  publishOptions,
  releaseKeys,
  type ReleaseApp,
} from "./install-artifacts";
import { createClient, pruneReleaseArtifacts, resolveUrl } from "./r2";

const USAGE =
  "Usage: publish-ios --profile <development|preview|testing> --ipa <path> --bundle-id <id> --bundle-version <v> --title <title> [--out-dir <dir>]";

function parseArgs(argv: string[]) {
  const { profile, outDir } = publishOptions(argv);
  const ipaPath = getArg(argv, "--ipa");
  const bundleId = getArg(argv, "--bundle-id");
  const bundleVersion = getArg(argv, "--bundle-version");
  const title = getArg(argv, "--title");
  if (!ipaPath || !bundleId || !bundleVersion || !title) {
    throw new Error(USAGE);
  }
  return { profile, ipaPath, bundleId, bundleVersion, title, outDir };
}

export async function publishIos(app: ReleaseApp): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const keys = releaseKeys(app, args.profile);
  const client = createClient();

  const ipaFile = Bun.file(args.ipaPath);
  if (!(await ipaFile.exists())) {
    throw new Error(`IPA not found: ${args.ipaPath}`);
  }
  await client.write(keys.ipa, ipaFile, { type: "application/octet-stream" });

  const plistBody = buildManifestPlist({
    ipaUrl: resolveUrl(client, keys.ipa),
    bundleId: args.bundleId,
    bundleVersion: args.bundleVersion,
    title: args.title,
  });
  mkdirSync(args.outDir, { recursive: true });
  writeFileSync(join(args.outDir, `${args.profile}.plist`), plistBody, "utf8");
  await client.write(keys.plist, plistBody, { type: "application/xml" });

  const remainingIpas = await pruneReleaseArtifacts(client, app, "ipa");

  const result = {
    profile: args.profile,
    platform: "ios",
    artifact: basename(args.ipaPath),
    ipaKey: keys.ipa,
    plistKey: keys.plist,
    remainingIpas,
  };
  writeFileSync(
    join(args.outDir, "publish-ios.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
