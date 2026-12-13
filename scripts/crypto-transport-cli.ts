import { parseArgs } from "node:util";
import { probeTransport } from "./crypto-transport";

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      role: { type: "string" },
      service: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      "server-name": { type: "string" },
      "ca-file": { type: "string" },
      "timeout-ms": { type: "string" },
    },
  });
  if (
    !values.port ||
    !/^[0-9]+$/.test(values.port) ||
    (values["timeout-ms"] !== undefined &&
      !/^[0-9]+$/.test(values["timeout-ms"]))
  ) {
    throw new Error("Invalid configuration");
  }
  const report = await probeTransport({
    role: values.role,
    service: values.service,
    host: values.host,
    port: Number(values.port),
    serverName: values["server-name"],
    caFile: values["ca-file"],
    timeoutMs:
      values["timeout-ms"] === undefined
        ? undefined
        : Number(values["timeout-ms"]),
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.results.some((result) => result.outcome !== "verified"))
    process.exitCode = 1;
}

if (import.meta.main) {
  main().catch(() => {
    process.stderr.write('{"outcome":"invalid-configuration-or-execution"}\n');
    process.exitCode = 1;
  });
}
