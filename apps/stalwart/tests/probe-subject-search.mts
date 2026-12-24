/** Probe PostgreSQL subject indexing on fresh, outbound-isolated Stalwart containers. */
import childProcess from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const MARKER = "zivhltjjiztavuxvdhhhncfflylqx";
const SUBJECT = `calm morning river ${MARKER}`;
export const PASSWORD = "solace-test-subject-probe";
export const CORE = "urn:ietf:params:jmap:core";
export const MAIL = "urn:ietf:params:jmap:mail";

const SUBJECTS: Record<string, { subject: string; queries: Record<string, [text: string, expected: boolean]> }> = {
  original: {
    subject: SUBJECT,
    queries: {
      calm: ["calm", true],
      morning: ["morning", true],
      river: ["river", true],
      marker: [MARKER, true],
      fullSubject: [SUBJECT, true],
      prefix: ["river*", true],
      phrase: ['"morning river"', true],
      reversedPhrase: [`"${MARKER} calm"`, false],
    },
  },
  german: {
    subject: `Die Versicherungen werden nach unserer Besprechung morgen alle Rechnungen prüfen. ${MARKER}`,
    queries: {
      literal: ["Rechnungen", true],
      literal2: ["Besprechung", true],
      umlaut: ["prüfen", true],
      prefix: ["Rechn*", true],
      phrase: ['"Besprechung morgen"', true],
      absent: ["neverpresent", false],
    },
  },
  english: {
    subject: `Quarterly reports for the river project ${MARKER}`,
    queries: {
      literal: ["reports", true],
      singular: ["report", false],
      prefix: ["report*", true],
      stopword: ["the", true],
      phrase: ['"the river"', true],
      absent: ["neverpresent", false],
    },
  },
};

const INDEX_QUERY = `SELECT json_build_object(
  'storedSubject', subj::text,
  'matchesSimpleVector', subj = to_tsvector('simple', '${SUBJECT}'),
  'matchesNorwegianVector', subj = to_tsvector('norwegian', '${SUBJECT}'),
  'englishRiverMatches', subj @@ plainto_tsquery('english', 'river'),
  'simpleRiverMatches', subj @@ plainto_tsquery('simple', 'river'),
  'norwegianRiverMatches', subj @@ plainto_tsquery('norwegian', 'river'))
  FROM s_email WHERE subj @@ plainto_tsquery('simple', '${MARKER}')`;

export function podman(...args: string[]): string {
  const { error, status, stdout } = childProcess.spawnSync("podman", args, { encoding: "utf8", timeout: 90_000 });
  if (status === 0) return stdout.trim();
  // The arguments hold passwords, so only the command's name is reported.
  throw new Error(`Disposable container ${args[0]} command failed (${error?.message ?? `exit ${status}`})`);
}

/** Retries a check until it passes; its last error surfaces at the deadline. */
export async function waitUntil<T>(check: () => T | Promise<T>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(200);
    }
  }
}

/** Runs one removal, trying three times. */
export async function removeOwned(command: string[]): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      podman(...command);
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(500);
    }
  }
}

/** Starts a container on the target's network that is removed together with it. */
type RunContainer = (name: string, env: Record<string, string>, ...args: string[]) => void;
type Target = { base: string; database: string; network: string; run: RunContainer; server: string };

/** Runs `use` against a fresh mail server and database, then removes everything it created. */
export async function withTarget<T>(image: string, use: (target: Target) => Promise<T>): Promise<T> {
  const network = `solace-subject-probe-${randomBytes(6).toString("hex")}`;
  const database = `${network}-pg`;
  const server = `${network}-mail`;
  const cleanup: string[][] = [];
  const run: RunContainer = (name, env, ...args) => {
    cleanup.unshift(["rm", "-f", "-v", "--ignore", "-t", "0", name]);
    const variables = Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
    podman("run", "-d", "--pull=never", "--name", name, "--network", network, ...variables, ...args);
  };
  // Node ends on Ctrl-C without running the finally block.
  const interrupt = () => {
    for (const command of cleanup) childProcess.spawnSync("podman", command);
    process.exit(130);
  };
  process.once("SIGINT", interrupt);
  let finished = false;
  try {
    podman("network", "create", "--internal", network);
    cleanup.unshift(["network", "rm", "-f", network]);
    run(
      database,
      { POSTGRES_USER: "solace_probe", POSTGRES_PASSWORD: PASSWORD, POSTGRES_DB: "stalwart_probe" },
      "--memory=512m",
      "mirror.gcr.io/library/postgres:18",
    );
    await waitUntil(() => podman("exec", database, "pg_isready", "-h", "127.0.0.1", "-U", "solace_probe", "-d", "stalwart_probe"));
    run(
      server,
      {
        PGHOST: database,
        PGDATABASE: "stalwart_probe",
        PGUSER: "solace_probe",
        PGPASSWORD: PASSWORD,
        SOLACE_TEST_ADMIN_PASSWORD: PASSWORD,
        SOLACE_TEST_PROVISIONER_PASSWORD: PASSWORD,
        SOLACE_TEST_NOREPLY_PASSWORD: PASSWORD,
        STALWART_WEBHOOK_SECRET: PASSWORD,
      },
      "--memory=1g",
      "--publish=127.0.0.1::8080",
      image,
    );
    const [details] = JSON.parse(podman("inspect", server));
    const bindings: { HostIp: string; HostPort: string }[] = details.NetworkSettings.Ports["8080/tcp"];
    if (bindings.length !== 1 || bindings[0].HostIp !== "127.0.0.1") {
      throw new Error("Refusing a target without an exclusive loopback binding");
    }
    await waitUntil(() => podman("exec", server, "test", "-f", "/tmp/solace-test-ready"), 180_000);
    const result = await use({ base: `http://127.0.0.1:${bindings[0].HostPort}`, database, network, run, server });
    finished = true;
    return result;
  } finally {
    const failures: string[] = [];
    for (const command of cleanup) {
      await removeOwned(command).catch((error: Error) => failures.push(error.message));
    }
    process.off("SIGINT", interrupt);
    // A cleanup failure must not hide the error that ended the probe.
    if (finished && failures.length > 0) throw new Error(`Disposable target cleanup failed: ${failures.join(", ")}`);
  }
}

export type Session = {
  primaryAccounts: Record<string, string>;
  uploadUrl: string;
  capabilities: Record<string, unknown>;
  accounts: Record<string, { accountCapabilities: Record<string, { maxDelayedSend?: number; submissionExtensions?: object }> }>;
};

/** The response fields the probes read. */
export type JmapResult = {
  ids: string[];
  list: { id: string; [property: string]: unknown }[];
  created?: Record<string, { id: string; undoStatus?: string; sendAt?: string }>;
  updated?: Record<string, unknown>;
  destroyed?: string[];
  notCreated?: Record<string, { type: string }>;
  notUpdated?: Record<string, { type: string }>;
};

async function request<T>(url: string, body?: string, contentType = "application/json", user = "noreply@solace.test"): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Basic ${btoa(`${user}:${PASSWORD}`)}`, "Content-Type": contentType },
    body,
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).pathname}`);
  return response.json();
}

export function getSession(base: string, user?: string): Promise<Session> {
  return waitUntil(() => request<Session>(`${base}/jmap/session`, undefined, undefined, user));
}

/** Returns a function that sends method calls in one request and resolves to their results. */
export function jmapClient(base: string, using: string[], user?: string) {
  return async (...calls: [method: string, args: object, id?: string][]): Promise<JmapResult[]> => {
    const methodCalls = calls.map(([method, args, id], index) => [method, args, id ?? String(index)]);
    const body = JSON.stringify({ using, methodCalls });
    const { methodResponses } = await request<{ methodResponses: [string, JmapResult, string][] }>(`${base}/jmap/`, body, undefined, user);
    if (methodResponses.some(([name]) => name === "error")) throw new Error("Synthetic JMAP method refused");
    return methodResponses.map(([, result]) => result);
  };
}

/** An encrypted draft, so only its subject can reach the index. */
function encryptedDraft(subject: string): string {
  // RFC 2047: each word outside ASCII becomes one encoded word.
  const encoded = subject.replace(/\S*\P{ASCII}\S*/gu, (word) => `=?utf-8?B?${Buffer.from(word).toString("base64")}?=`);
  return [
    "From: noreply@solace.test",
    "To: noreply@solace.test",
    `Subject: ${encoded}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="probe"',
    "",
    "--probe",
    "Content-Type: application/pgp-encrypted",
    "",
    "Version: 1",
    "",
    "--probe",
    "Content-Type: application/octet-stream",
    "Content-Disposition: inline",
    "",
    "-----BEGIN PGP MESSAGE-----",
    "",
    Buffer.alloc(48, "synthetic").toString("base64"),
    "-----END PGP MESSAGE-----",
    "",
    "--probe--",
    "",
  ].join("\r\n");
}

async function probeSubjects({ base, database, server }: Target) {
  const session = await getSession(base);
  const jmap = jmapClient(base, [CORE, MAIL]);
  const accountId = session.primaryAccounts[MAIL];
  const [{ list: mailboxes }] = await jmap(["Mailbox/get", { accountId }]);
  const drafts = mailboxes.find(({ role }) => role === "drafts")?.id ?? "";
  const { pathname } = new URL(session.uploadUrl.replace("{accountId}", accountId));
  if (!pathname.startsWith("/jmap/upload/")) throw new Error("Unexpected disposable upload path");

  const probeSubject = async ({ subject, queries }: (typeof SUBJECTS)[string]) => {
    const { blobId } = await request<{ blobId: string }>(base + pathname, encryptedDraft(subject), "message/rfc822");
    const draft = { blobId, mailboxIds: { [drafts]: true }, keywords: { $draft: true } };
    const [imported] = await jmap(["Email/import", { accountId, emails: { draft } }]);
    const id = imported.created?.draft?.id;
    if (!id) throw new Error("Synthetic draft import refused");
    try {
      const matches = async (field: string, text: string) => {
        const [{ ids }] = await jmap(["Email/query", { accountId, filter: { [field]: text, inMailbox: drafts }, limit: 100 }]);
        return ids.includes(id);
      };
      await waitUntil(async () => {
        if (!(await matches("subject", MARKER))) throw new Error("Synthetic draft has not entered the index");
      });
      const actual: Record<string, Record<string, boolean>> = { subject: {}, text: {} };
      let passed = true;
      for (const field of Object.keys(actual)) {
        for (const [name, [text, expected]] of Object.entries(queries)) {
          actual[field][name] = await matches(field, text);
          passed &&= actual[field][name] === expected;
        }
      }
      if (subject !== SUBJECT) return { queries: actual, passed };
      const index: { matchesSimpleVector: boolean } = JSON.parse(
        podman("exec", database, "psql", "-U", "solace_probe", "-d", "stalwart_probe", "-Atc", INDEX_QUERY),
      );
      return { queries: actual, index, passed: passed && index.matchesSimpleVector };
    } finally {
      const [{ destroyed = [] }] = await jmap(["Email/set", { accountId, destroy: [id] }]);
      if (!destroyed.includes(id)) throw new Error("Synthetic draft cleanup refused");
    }
  };

  const checks: Record<string, Awaited<ReturnType<typeof probeSubject>>> = {};
  for (const [name, subject] of Object.entries(SUBJECTS)) checks[name] = await probeSubject(subject);
  return {
    stalwart: podman("exec", server, "/usr/local/bin/stalwart", "--version"),
    checks,
    passed: Object.values(checks).every(({ passed }) => passed),
    reproduced: checks.original.queries.subject.river === false,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "assert-fixed": { type: "boolean" },
      image: { type: "string", default: "localhost/solace-test-stalwart" },
    },
  });
  const report = await withTarget(values.image, async (target) => {
    const outcome = await probeSubjects(target);
    console.log(JSON.stringify(outcome, null, 2));
    return outcome;
  });
  if (values["assert-fixed"] && !report.passed) process.exitCode = 1;
}
