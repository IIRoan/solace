import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { getDefaultConfig, type MetroConfig } from "expo/metro-config";

/** Both apps' Metro config: OpenPGP.js loads through a Hermes shim and Node crypto maps to quick-crypto. */
export function createNativeMetroConfig(
  projectRoot: string,
  openpgpShim = join(import.meta.dirname, "src/lib/openpgp-hermes.ts"),
): MetroConfig {
  execFileSync("bun", ["run", "notices"], { cwd: join(projectRoot, "../.."), stdio: "inherit" });
  const config = getDefaultConfig(projectRoot);
  return {
    ...config,
    resolver: {
      ...config.resolver,
      resolveRequest: (context, moduleName, platform) => {
        if (moduleName === "openpgp") {
          return { type: "sourceFile", filePath: openpgpShim };
        }
        const native = platform === "ios" || platform === "android";
        const target =
          native && moduleName === "crypto"
            ? "react-native-quick-crypto"
            : moduleName;
        return context.resolveRequest(context, target, platform);
      },
    },
  };
}
