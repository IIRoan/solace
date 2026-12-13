import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { z } from "../packages/calendar-core/src/zod";

const hostname = z
  .string()
  .max(253)
  .refine(
    (value) =>
      !isIP(value) &&
      value
        .split(".")
        .every((label) =>
          /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label),
        ),
  );

export const probeConfigSchema = z
  .strictObject({
    role: z.enum([
      "web",
      "api",
      "mail-https",
      "mx",
      "database",
      "apns",
      "storage",
      "backup",
    ]),
    service: z.enum(["https", "smtp", "postgres"]),
    host: hostname,
    port: z.number().int().min(1).max(65535),
    serverName: hostname,
    caFile: z
      .string()
      .max(4096)
      .refine((value) => isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value))
      .optional(),
    timeoutMs: z.number().int().min(100).max(20000).default(10000),
  })
  .refine((config) => {
    const expected =
      config.role === "database"
        ? "postgres"
        : config.role === "mx"
          ? "smtp"
          : "https";
    return config.service === expected;
  });

export type ProbeConfig = z.infer<typeof probeConfigSchema>;
export type Offer = "X25519MLKEM768" | "X25519";
const MAX_OUTPUT = 32768;
const offers: readonly Offer[] = ["X25519MLKEM768", "X25519"];

export type Execution = {
  outcome: "completed" | "timeout" | "output-limit" | "execution-failed";
  code: number | null;
  output: string;
};
export type Executor = (
  args: readonly string[],
  timeoutMs: number,
) => Promise<Execution>;

export function buildProbeArgs(input: ProbeConfig, offer: Offer): string[] {
  const config = probeConfigSchema.parse(input);
  if (!offers.includes(offer)) throw new Error("Invalid exchange offer");
  return [
    "s_client",
    "-connect",
    `${config.host}:${config.port}`,
    "-servername",
    config.serverName,
    "-verify_hostname",
    config.serverName,
    "-verify_return_error",
    "-tls1_3",
    "-groups",
    offer,
    "-brief",
    ...(config.caFile
      ? ["-CAfile", config.caFile, "-no-CApath", "-no-CAstore"]
      : []),
    ...(config.service === "https" ? [] : ["-starttls", config.service]),
  ];
}

export const executeOpenSsl: Executor = (args, timeoutMs) => {
  const child = spawn("openssl", [...args], {
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    // Do not inherit credentials, TLS key-log settings or a caller's OpenSSL configuration.
    env: {
      PATH: process.env.PATH,
      LANG: "C",
      LC_ALL: "C",
      OPENSSL_CONF: "/dev/null",
    },
  });
  return observeProbeProcess(child, timeoutMs);
};

export function observeProbeProcess(
  child: ChildProcessByStdio<null, Readable, Readable>,
  timeoutMs: number,
): Promise<Execution> {
  return new Promise((resolve) => {
    let output = "";
    let bytes = 0;
    let forced: Execution["outcome"] | undefined;
    const stop = (outcome: Execution["outcome"]) => {
      forced ??= outcome;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const collect = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) {
        stop("output-limit");
        return;
      }
      if (!forced) output += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ outcome: "execution-failed", code: null, output: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        outcome: forced ?? "completed",
        code,
        output: forced ? "" : output,
      });
    });
  });
}

const signatureNames = [
  "ECDSA",
  "RSA-PSS",
  "RSA",
  "Ed25519",
  "Ed448",
  "ecdsa_secp256r1_sha256",
  "ecdsa_secp384r1_sha384",
  "ecdsa_secp521r1_sha512",
  "rsa_pss_rsae_sha256",
  "rsa_pss_rsae_sha384",
  "rsa_pss_rsae_sha512",
  "rsa_pss_pss_sha256",
  "rsa_pss_pss_sha384",
  "rsa_pss_pss_sha512",
];

function field(output: string, name: string): string | undefined {
  const matches = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith(`${name}: `));
  if (matches.length !== 1) return undefined;
  return matches[0]?.slice(name.length + 2).trim();
}

export function parseNegotiation(execution: Execution, offer: Offer) {
  if (execution.outcome !== "completed") return { outcome: execution.outcome };
  if (execution.code !== 0) return { outcome: "probe-failed" as const };
  const output = execution.output;
  if (Buffer.byteLength(output) > MAX_OUTPUT)
    return { outcome: "output-limit" as const };
  const fieldNames = [
    "Protocol version",
    "Ciphersuite",
    "Verification",
    "Negotiated TLS1.3 group",
    "Server Temp Key",
    "Peer Temp Key",
    "Signature type",
  ];
  if (
    fieldNames.some(
      (name) =>
        output.split(/\r?\n/).filter((line) => line.startsWith(`${name}: `))
          .length > 1,
    )
  ) {
    return { outcome: "unrecognized-negotiation" as const };
  }
  const protocol = field(output, "Protocol version");
  const cipher = field(output, "Ciphersuite");
  const verification = field(output, "Verification");
  const groups = [
    field(output, "Negotiated TLS1.3 group"),
    field(output, "Server Temp Key")?.split(",")[0],
    field(output, "Peer Temp Key")?.split(",")[0],
  ].filter((value) => value !== undefined);
  const group = groups[0];
  const signature = field(output, "Signature type");
  if (groups.some((value) => value !== group))
    return { outcome: "unrecognized-negotiation" as const };
  if (
    verification !== "OK" ||
    /verify error|verification error|Verification error/i.test(output)
  ) {
    return { outcome: "verification-unconfirmed" as const };
  }
  if (
    protocol !== "TLSv1.3" ||
    group !== offer ||
    !cipher ||
    ![
      "TLS_AES_256_GCM_SHA384",
      "TLS_AES_128_GCM_SHA256",
      "TLS_CHACHA20_POLY1305_SHA256",
    ].includes(cipher) ||
    !signature ||
    !signatureNames.includes(signature)
  ) {
    return { outcome: "unrecognized-negotiation" as const };
  }
  return {
    outcome: "verified" as const,
    protocol,
    group,
    cipher,
    handshakeSignature: signature,
    exchange:
      offer === "X25519MLKEM768" ? ("hybrid" as const) : ("classical" as const),
  };
}

export async function probeTransport(
  input: unknown,
  execute: Executor = executeOpenSsl,
) {
  const config = probeConfigSchema.parse(input);
  const results = [];
  for (const offer of offers) {
    const execution = await execute(
      buildProbeArgs(config, offer),
      config.timeoutMs,
    ).catch((): Execution => ({
      outcome: "execution-failed",
      code: null,
      output: "",
    }));
    results.push({ offer, ...parseNegotiation(execution, offer) });
  }
  return {
    schemaVersion: 1,
    evidence: "endpoint-capability" as const,
    applicationMeasurement: false,
    role: config.role,
    service: config.service,
    results,
  };
}
