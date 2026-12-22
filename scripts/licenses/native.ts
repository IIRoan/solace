import { readFileSync } from "node:fs";
import { join } from "node:path";

// Review the upstream license files again when a native dependency changes.

// https://github.com/boostorg/boost/blob/boost-1.84.0/LICENSE_1_0.txt (also 1.83.0)

// https://github.com/google/double-conversion/blob/v1.1.6/LICENSE

// https://github.com/fastfloat/fast_float/blob/v8.0.0/LICENSE-MIT

// https://github.com/fmtlib/fmt/blob/12.1.0/LICENSE

// https://github.com/google/glog/blob/v0.3.5/COPYING

// https://github.com/facebook/folly/blob/v2024.11.18.00/LICENSE

// https://github.com/facebook/hermes/blob/hermes-v260318099.0.5/LICENSE

// https://github.com/openssl/openssl/blob/openssl-3.6.2/LICENSE.txt
const libraries = [
  ["Boost", "1.84.0", "BSL-1.0", "boost", "boost"],
  [
    "double-conversion",
    "1.1.6",
    "BSD-3-Clause",
    "double-conversion",
    "DoubleConversion",
  ],
  ["fast_float", "8.0.0", "MIT", "fast_float", "fastFloat"],
  ["fmt", "12.1.0", "MIT", "fmt", "fmt"],
  ["glog", "0.3.5", "BSD-3-Clause", "glog", "glog"],
  ["Folly", "2024.11.18.00", "Apache-2.0 AND MIT", "folly", "folly"],
] as const;

export function nativeNotices(root: string) {
  const read = (file: string) =>
    readFileSync(join(root, "node_modules", file), "utf8");
  const rn = (file: string) => read(`react-native/${file}`);
  const { versions: android } = Bun.TOML.parse(
    rn("gradle/libs.versions.toml"),
  ) as { versions: Record<string, string> };
  function notice(
    name: string,
    version: string,
    license: string,
    file: string,
    actual: string | undefined,
  ) {
    if (actual !== version)
      throw new Error(
        `Review ${name} license for ${actual ?? "unknown version"} in scripts/licenses`,
      );
    // Keep compound files intact, including Folly's separate FarmHash notice.
    const body = readFileSync(
      join(import.meta.dir, file + ".txt"),
      "utf8",
    ).trim();
    if (!body) throw new Error(`Missing license for ${name}`);
    return { name, version, license, body, copyright: [] as string[] };
  }
  const notices = libraries.map(([name, version, license, file, key]) => {
    const ios =
      file === "folly"
        ? rn("scripts/cocoapods/helpers.rb").match(
            /@@folly_config\s*=\s*\{\s*:version\s*=>\s*'([^']+)'/,
          )?.[1]
        : rn(
            `third-party-podspecs/${file === "double-conversion" ? key : file}.podspec`,
          ).match(/spec\.version\s*=\s*["']([^"']+)/)?.[1];
    if (
      file !== "boost" &&
      android[key.toLowerCase()] !== version &&
      android[key] !== version
    ) {
      throw new Error(`Review Android ${name} version in scripts/licenses`);
    }
    return notice(name, version, license, file, ios);
  });
  notices.push(
    notice(
      "Boost",
      "1.83.0",
      "BSL-1.0",
      "boost",
      android.boost?.replaceAll("_", "."),
    ),
    notice(
      "Hermes",
      "260318099.0.5",
      "MIT",
      "hermes",
      rn("sdks/.hermesv1version")
        .trim()
        .replace(/^hermes-v/, ""),
    ),
    notice(
      "OpenSSL",
      "3.6.2",
      "Apache-2.0",
      "openssl",
      read("react-native-quick-crypto/QuickCrypto.podspec").match(
        /openssl_version = "([^"]+)"/,
      )?.[1],
    ),
  );
  if (
    !read("react-native-quick-crypto/android/build.gradle").includes(
      "openssl-static:3.6.2-",
    )
  ) {
    throw new Error("Review Android OpenSSL license in scripts/licenses");
  }
  return notices;
}
