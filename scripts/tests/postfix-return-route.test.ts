import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const patch = join(import.meta.dir, "../../apps/stalwart/vps/postfix-return-route.patch");
const frontend = `frontend ft_smtp
    bind *:25
    default_backend bk_smtp

backend bk_smtp
    server local 192.0.2.1:22525 send-proxy-v2 check
    server standby 192.0.2.2:22525 send-proxy-v2 check backup
`;
const relay = `myhostname = mx.solace.onl
myorigin = $myhostname
inet_interfaces = all
mydestination = localhost
`;
const submission = `127.0.0.1:2525 inet n       -       n       -       -       smtpd
  -o syslog_name=postfix/submission-2525
  -o smtpd_forbid_unauth_pipelining=no
  -o smtpd_tls_security_level=encrypt
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_tls_auth_only=yes
  -o smtpd_relay_restrictions=permit_sasl_authenticated,reject_unauth_destination
  -o smtpd_recipient_restrictions=permit_sasl_authenticated,reject
  -o local_header_rewrite_clients=static:all
  -o smtpd_hide_client_session=yes
  -o smtpd_reject_unlisted_recipient=no
`;
const other = submission.replaceAll("2525", "587");

test("Only the private submission relay rejects unknown domains early and Solace returns use the MX backend", () => {
  const root = mkdtempSync(join(tmpdir(), "solace-return-"));
  const proxy = join(root, "etc/haproxy/haproxy.cfg");
  const main = join(root, "etc/postfix/main.cf");
  const master = join(root, "etc/postfix/master.cf");
  const apply = (...args: string[]) =>
    execFileSync("git", ["apply", "--no-index", ...args, patch], { cwd: root });

  try {
    mkdirSync(join(root, "etc/haproxy"), { recursive: true });
    mkdirSync(join(root, "etc/postfix"), { recursive: true });
    writeFileSync(proxy, frontend);
    writeFileSync(main, relay);
    writeFileSync(master, other + submission);
    apply();
    const services = readFileSync(master, "utf8");
    expect(services.startsWith(other)).toBe(true);
    const changed = services.slice(other.length);
    expect(changed).toContain("smtpd_recipient_restrictions=reject_unknown_recipient_domain,permit_sasl_authenticated,reject\n");
    expect(changed).toContain("unknown_address_reject_code=550\n");
    expect(changed).toContain("unknown_address_tempfail_action=defer\n");
    expect(changed).toContain("smtpd_relay_restrictions=permit_sasl_authenticated,reject_unauth_destination\n");

    const config = readFileSync(proxy, "utf8");
    const bind = config.match(/^    bind 127\.0\.0\.1:(\d+)$/m);
    if (!bind) throw new Error("Missing private SMTP listener");
    expect(Number(bind[1])).toBeGreaterThan(1023);
    const route = `    tcp-request connection set-dst-port int(25) if { dst_port ${bind[1]} }`;
    expect(config).toBe(frontend.replace("    bind *:25", `    bind *:25\n${bind[0]}\n${route}`));

    const map = `transport_maps = inline:{solace.onl=smtp:[127.0.0.1]:${bind[1]}}`;
    const settings = readFileSync(main, "utf8");
    expect(settings.split("\n")).toContain(map);
    expect(settings.replace(map + "\n", "")).toBe(relay);

    apply("--reverse");
    expect(readFileSync(proxy, "utf8")).toBe(frontend);
    expect(readFileSync(main, "utf8")).toBe(relay);
    expect(readFileSync(master, "utf8")).toBe(other + submission);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
