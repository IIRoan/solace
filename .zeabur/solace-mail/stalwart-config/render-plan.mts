/** Fills the DNS key and the secret addresses of alert webhooks into the settings plan. An alert whose address is not set is left out. */
import { readFileSync, writeFileSync } from "node:fs";

type Alert = { channel: { url?: { variableName: string } } };
type DnsServer = { secret: { variableName: string } };

const DISCORD_WEBHOOK = /^https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;

/** Stalwart takes a webhook address only as text, and reads a variable for the DNS key only after a restart, so both are resolved before the plan is applied. */
export function renderPlan(plan: string, env: Record<string, string | undefined>): string {
  const render = (line: string): string => {
    const operation = JSON.parse(line);
    if (operation.object === "DnsServer") {
      const servers = Object.entries<DnsServer>(operation.value).map(([id, server]) => {
        const secret = env[server.secret.variableName]?.trim();
        if (!secret) throw new Error(`${server.secret.variableName} is not set`);
        return [id, { ...server, secret: { "@type": "Value", secret } }];
      });
      return JSON.stringify({ ...operation, value: Object.fromEntries(servers) });
    }
    if (operation.object !== "Alert") return line;
    const alerts = Object.entries<Alert>(operation.value).flatMap(([id, alert]): [string, object][] => {
      const variable = alert.channel.url?.variableName;
      if (!variable) return [[id, alert]];
      const url = env[variable]?.trim();
      if (!url) return [];
      if (!DISCORD_WEBHOOK.test(url)) throw new Error(`${variable} is not a Discord webhook address`);
      return [[id, { ...alert, channel: { ...alert.channel, url } }]];
    });
    return JSON.stringify({ ...operation, value: Object.fromEntries(alerts) });
  };
  return `${plan.trim().split("\n").map(render).join("\n")}\n`;
}

if ((import.meta as ImportMeta & { main: boolean }).main) {
  const [source, target] = process.argv.slice(2);
  try {
    const plan = readFileSync(source, "utf8");
    const rendered = renderPlan(plan, process.env);
    writeFileSync(target, rendered, { mode: 0o600 });
    console.log(rendered.includes('"format":"discord"') ? "Discord alerts included." : "No Discord webhook set: alerts go to email only.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The plan could not be rendered");
    process.exitCode = 1;
  }
}
