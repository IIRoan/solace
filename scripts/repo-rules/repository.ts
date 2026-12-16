import * as path from "path";

import { type Finding, type Rule, CLIENT_SOURCE, appSourceUnder, matchLines, sourceUnder } from "./engine";

const FORBIDDEN_DEPENDENCIES: Array<[RegExp, string]> = [
  [/^(nodemailer|imapflow|node-imap|imap|imap-simple|emailjs|smtp-.*|poplib|resend)$/, "mail is JMAP-only"],
  [
    /^(posthog-.*|mixpanel.*|@segment\/.*|@amplitude\/.*|amplitude-js|@vercel\/analytics|react-ga4?|logrocket|@fullstory\/.*|hotjar.*|@datadog\/browser-rum)$/,
    "no third-party analytics or session tracking",
  ],
  [/^(@sentry\/.*|@bugsnag\/.*|bugsnag-.*|rollbar|@honeybadger-io\/.*|raygun.*|@embrace-io\/.*)$/, "no crash or error-reporting SDKs"],
  [/^@tanstack\/.*-persist(er|-client)?.*$/, "query cache must not be persisted (PII at rest)"],
  [/^(zustand|redux|@reduxjs\/toolkit|jotai|mobx|recoil|valtio)$/, "state is TanStack Query + React Context"],
  [/^(yup|joi|valibot|arktype|superstruct)$/, "validation is Zod"],
  [/^(axios|ky|got|node-fetch)$/, "HTTP goes through @workspace/calendar-client / fetch"],
  [/^(moment|moment-timezone|dayjs|luxon)$/, "dates use date-fns + @workspace/calendar-core"],
  [/^(framer-motion|react-spring|@react-spring\/.*|animejs|velocity-animate)$/, "web motion uses WAAPI via @workspace/ui/lib/motion"],
  [/^(nativewind|styled-components|@emotion\/.*|@stitches\/.*)$/, "no new UI or CSS-in-JS libraries"],
];

const ALLOWED_ENV_FILES = new Set(["apps/web/.env.production"]);
const PRIVATE_KEY_FILE = /\.(p8|pem|key|p12|pfx|jks|keystore|ppk|private)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/;

export const repositoryRules: Rule[] = [
  {
    id: "native-deployment-config",
    summary: "Native deployment values come from shared EAS variables, never repeated build/workflow env or fixed Solace service URLs.",
    files: (file) =>
      /^apps\/native-(calendar|mail)\/eas\.json$/.test(file) ||
      /^\.github\/workflows\/(expo-update|mobile-internal-build|mobile-store-build)\.ya?ml$/.test(file) ||
      appSourceUnder(["apps/native-calendar/", "apps/native-mail/", "packages/native-core/src/"])(file),
    check(file) {
      const findings = matchLines(
        file,
        /https?:\/\/(?:[\w-]+\.)*solace\.onl\b/,
        () => "derive native service URLs from the shared runtime environment",
      );
      if (/\.(json|ya?ml)$/.test(file.path)) {
        findings.push(...matchLines(
          file,
          /\b(?:(?:EXPO_PUBLIC_|SOLACE_)(?:API_URL|APP_URL)|PASSKEY_ORIGIN|(?:EXPO|SOLACE)_ENABLE_IOS_ASSOCIATED_DOMAINS)["']?\s*:/,
          () => "manage deployment values in shared EAS variables; profiles select only the variant and environment source",
        ));
      }
      return findings;
    },
    examples: {
      path: "apps/native-mail/eas.json",
      bad: ['{"env":{"SOLACE_API_URL":"https://api.example.test"}}', '{"env":{"EXPO_PUBLIC_APP_URL":"https://app.example.test"}}', '{"url":"https://solace.onl/privacy"}'],
      good: ['{"env":{"APP_VARIANT":"preview","SOLACE_ENV_SOURCE":"eas"}}'],
    },
  },
  {
    id: "forbidden-dependencies",
    summary: "Workspace manifests must not depend on banned mail, analytics, error-reporting, state, validation, HTTP, date, or UI libraries.",
    files: (file) => /^(apps|packages)\/[^/]+\/package\.json$/.test(file),
    check(file) {
      const manifest: Record<string, unknown> = JSON.parse(file.text);
      const findings: Finding[] = [];
      for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
        const deps = manifest[field];
        if (!deps || typeof deps !== "object") continue;
        for (const dep of Object.keys(deps)) {
          const hit = FORBIDDEN_DEPENDENCIES.find(([pattern]) => pattern.test(dep));
          if (hit) findings.push({ line: 1, message: `forbidden dependency "${dep}" (${hit[1]})` });
        }
      }
      return findings;
    },
    examples: {
      path: "apps/web/package.json",
      bad: ['{ "dependencies": { "axios": "1.0.0" } }', '{ "devDependencies": { "framer-motion": "12.0.0" } }', '{ "dependencies": { "@sentry/nextjs": "10.0.0" } }'],
      good: ['{ "dependencies": { "zod": "3.25.0" } }'],
    },
  },
  {
    id: "no-pii-tracking-config",
    summary: "Error reporting never sends default PII, never enables IP tracking, and the query cache is never persisted.",
    files: sourceUnder(["apps/", "packages/"], /\.[cm]?[jt]sx?$/),
    check: (file) =>
      matchLines(
        file,
        /sendDefaultPii\s*:\s*true|disableIpTracking\s*:\s*false|persistQueryClient|PersistQueryClientProvider/,
        (match) => `privacy-violating configuration "${match[0]}"`,
      ),
    examples: {
      path: "apps/web/lib/errors.ts",
      bad: ["init({ sendDefaultPii: true });", "persistQueryClient({ queryClient });"],
      good: ["init({ sendDefaultPii: false });"],
    },
  },
  {
    id: "no-committed-secrets",
    summary: "Only .env*.example files (and the public web production env) and no private keys may be committed.",
    files: (file) => {
      const base = path.basename(file);
      return (base.startsWith(".env") && !base.endsWith(".example") && !ALLOWED_ENV_FILES.has(file)) || PRIVATE_KEY_FILE.test(file);
    },
    check: (file) => [
      {
        line: 1,
        message: PRIVATE_KEY_FILE.test(file.path)
          ? "private key material must not be committed"
          : "env files must not be committed (use .env*.example)",
      },
    ],
    examples: { path: "apps/web/.env", bad: ["SECRET=1"], good: [] },
  },
  {
    id: "workflow-bun",
    summary: "Use Bun for workflow scripts and request Node.js through setup-workspace only for tools that need it.",
    files: (file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file),
    check: (file) => [
      ...matchLines(file, /^[ \t]*(?:- )?uses: *["']?\S+\/[^/\s]*setup-node@/m, () => "use setup-workspace with node-for to name the tool that needs Node.js"),
      ...matchLines(file, /^[ \t]*(?:(?:- )?run: *)?node +(?:--test\b|\S+\.m?ts\b)/m, () => "run TypeScript scripts and tests with Bun"),
    ],
    examples: {
      path: ".github/workflows/example.yml",
      bad: ["- uses: actions/setup-node@v6", "- run: node --test scripts/test.mts", "  node scripts/release.ts"],
      good: ["- uses: ./.github/actions/setup-workspace", "  run: bun test ./scripts/test.mts", "  bun scripts/release.ts"],
    },
  },
  {
    id: "pinned-workflow-actions",
    summary: "Workflows and composite actions use local actions or pin a full commit SHA.",
    files: (file) => /^\.github\/(?:workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/.test(file),
    check: (file) =>
      matchLines(
        file,
        /^\s*(?:-\s+)?uses:\s*["']?(?!\.\/|[^\s"'#]+@[0-9a-f]{40}(?![^\s"'#]))([^\s"'#]+)/m,
        (match) => `pin "${match[1]}" to a full commit SHA with a version comment`,
      ),
    examples: {
      path: ".github/workflows/example.yml",
      bad: [
        "      - uses: actions/checkout@v4",
        "      - uses: chainguard-actions/actions-checkout@37298d8 # v7.0.1",
        '      - uses: "actions/cache@main"',
      ],
      good: [
        "      - uses: chainguard-actions/actions-checkout@37298d8de412b35988dd165ffae45f45b329d365 # v7.0.1",
        "    uses: ./.github/workflows/native-checks.yml",
      ],
    },
  },
  {
    id: "no-alternate-mail-transport",
    summary: "Mail runs over JMAP only: no SMTP/IMAP/POP3 URLs or Resend, and the provisioning token stays in the admin client.",
    files: sourceUnder([...CLIENT_SOURCE, "packages/"]),
    check(file) {
      const findings = matchLines(
        file,
        /\b(smtps?|imaps?|pop3s?):\/\/|api\.resend\.com|from ["']resend["']/,
        (match) => `alternate mail transport "${match[0]}"; use JMAP (StalwartJmapClient or the backend proxy)`,
      );
      findings.push(
        ...matchLines(
          file,
          /STALWART_PROVISION_TOKEN/,
          () => "STALWART_PROVISION_TOKEN belongs to the API's provisioning client; mailbox access runs as the owner",
        ),
      );
      return findings;
    },
    examples: {
      path: "apps/web/lib/mail/example.ts",
      bad: ['const url = "smtp://mail.example.com";', "const token = process.env.STALWART_PROVISION_TOKEN;"],
      good: ["const jmap = await stalwartUserJmap(userId);"],
    },
  },
  {
    id: "zod-namespace-import",
    summary: "Zod is imported as a namespace, so bundlers drop the locales and JSON Schema code a page never uses.",
    files: sourceUnder(["apps/", "packages/", "e2e/"]),
    check(file) {
      return matchLines(
        file,
        /import\s+(?:type\s+)?\{[^}]*\bz\b[^}]*\}\s+from\s+["'][^"']*zod["']/,
        () => 'import Zod as `import * as z from "@workspace/calendar-core/zod"`; a named `z` ships all of Zod to every page',
      );
    },
    examples: {
      path: "apps/web/lib/example.ts",
      bad: ['import { z } from "@workspace/calendar-core/zod";', 'import type { z } from "./zod";'],
      good: ['import * as z from "@workspace/calendar-core/zod";', 'import { config } from "zod";'],
    },
  },
];
