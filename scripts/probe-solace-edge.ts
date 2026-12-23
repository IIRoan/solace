/** Check Solace HTTPS and SMTP with certificate validation, over public DNS or pinned to each Webdock worker. */
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const MX_HOSTS = ["mx.solace.onl", "mx2.solace.onl"];
const HTTPS_ROUTES = [
  "api.solace.onl/api/health",
  "api.solace.onl/api/health/mail-jmap",
  "mail.solace.onl/jmap/session",
  "autoconfig.solace.onl/mail/config-v1.1.xml",
  "autodiscover.solace.onl/autodiscover/autodiscover.json?Protocol=AutodiscoverV1",
  "ua-auto-config.solace.onl/.well-known/user-agent-configuration.json",
  "mta-sts.solace.onl/.well-known/mta-sts.txt",
];

/** Connects to the target while validating the certificate of the URL's host; an empty target uses public DNS. */
function curl(url: string, target: string, port: string, ...args: string[]): string {
  const connect = ["--connect-to", `::${target}:${port}`, "--max-time", "10"];
  return execFileSync("curl", ["--silent", "--show-error", ...connect, ...args, url], { encoding: "utf8" });
}

function checkHttps(target: string, port: string, routes = HTTPS_ROUTES): void {
  for (const route of routes) {
    const lines = curl(`https://${route}`, target, port, "--write-out", "\n%{http_code}").split(/\r?\n/);
    const status = lines.pop();
    if (status !== "200") throw new Error(`${route} expected HTTP 200, got ${status}`);
    if (route.endsWith("/mta-sts.txt")) {
      const hosts = lines.filter((line) => line.startsWith("mx:")).map((line) => line.slice(3).trim());
      if (!lines.includes("mode: enforce") || hosts.sort().join() !== MX_HOSTS.join()) {
        throw new Error("MTA-STS policy does not enforce the expected MX hosts");
      }
    }
    console.log(`${target || "public DNS"} ${route} HTTPS passed`);
  }
}

function checkSmtp(host: string, target: string, port: string): void {
  curl(`smtp://${host}/probe.solace.onl`, target, port, "--ssl-reqd", "--request", "NOOP");
  console.log(`${host} STARTTLS passed`);
}

const { values } = parseArgs({
  options: {
    "https-port": { type: "string", default: "443" },
    "smtp-port": { type: "string", default: "25" },
    "skip-smtp": { type: "boolean" },
    "public-dns": { type: "boolean" },
    "mx-https": { type: "boolean" },
    primary: { type: "string", default: "" },
    secondary: { type: "string", default: "" },
  },
});
const targets = [values.primary, values.secondary];
for (const target of new Set(targets)) checkHttps(target, values["https-port"]);
if (!values["skip-smtp"]) MX_HOSTS.forEach((host, index) => checkSmtp(host, targets[index], values["smtp-port"]));
if (values["mx-https"]) {
  checkHttps(values.primary, values["https-port"], [`${MX_HOSTS[0]}/.well-known/mta-sts.txt`]);
}
if (values["public-dns"] && !targets.includes("")) checkHttps("", "443");
