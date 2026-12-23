import ts from "typescript";

import { HERMES_MISSING_BUILTINS } from "../../packages/native-core/hermes-missing-builtins";
import { type Rule, CLIENT_SOURCE, appSourceUnder, calleeName, enclosingFunctionName, find, sourceUnder, walk } from "./engine";

const NATIVE_BUNDLED_SOURCE = [
  "apps/native-calendar/",
  "apps/native-mail/",
  "packages/native-core/src/",
  "packages/calendar-core/src/",
  "packages/calendar-client/src/",
  "packages/calendar-ics/src/",
  "packages/design-tokens/src/",
  "packages/e2ee/src/",
  "packages/logger/src/",
  "packages/runtime/src/",
];

const HERMES_MISSING_STATICS = new Set<string>(HERMES_MISSING_BUILTINS.filter((path) => !path.includes(".prototype.")));

const HERMES_MISSING_METHODS = new Set(HERMES_MISSING_BUILTINS.flatMap((path) => path.split(".prototype.").slice(1)));

const QUERY_PRIMITIVES = new Set(["useQuery", "useQueries", "useInfiniteQuery", "useSuspenseQuery", "useSuspenseInfiniteQuery", "useMutation"]);

const QUERY_KEY_METHODS = new Set([
  "invalidateQueries",
  "refetchQueries",
  "removeQueries",
  "resetQueries",
  "cancelQueries",
  "setQueryData",
  "getQueryData",
  "setQueriesData",
  "getQueriesData",
  "ensureQueryData",
  "fetchQuery",
  "prefetchQuery",
]);

const isQueryKeyFactory = (file: string) => /query-keys\.ts$/.test(file);

const isStaticString = (node: ts.Node) => ts.isStringLiteralLike(node);

const PLAINTEXT_CONTENT_KEYS = new Set(["title", "description", "location", "name"]);

const LOCAL_TIME_IMPORTS = new Set(["startOfDay", "endOfDay", "isToday", "isTomorrow", "isYesterday", "isSameDay", "format"]);

export const clientRules: Rule[] = [
  {
    id: "client-api-boundary",
    summary: "App code reaches Solace APIs through @workspace/calendar-client; raw fetch/XMLHttpRequest needs an allow comment naming the protocol.",
    files: appSourceUnder(CLIENT_SOURCE),
    check: (file) =>
      find(file, (node) => {
        if (ts.isCallExpression(node) && ["fetch", "globalThis.fetch", "window.fetch"].includes(node.expression.getText())) {
          return "raw fetch in app code; use @workspace/calendar-client (or allow-comment a separate protocol such as JMAP)";
        }
        if (ts.isNewExpression(node) && node.expression.getText() === "XMLHttpRequest") return "XMLHttpRequest in app code; use @workspace/calendar-client";
        return null;
      }),
    examples: {
      path: "apps/web/hooks/use-events.ts",
      bad: ['const res = await fetch("/api/events");', "const xhr = new XMLHttpRequest();"],
      good: ["const events = await calendarApi.listEvents(range);"],
    },
  },
  {
    id: "e2ee-client-content",
    summary: "Payloads never carry plaintext title/description/location/name next to ciphertext; build them with the shared E2EE request builders.",
    files: sourceUnder(["packages/calendar-client/src/", "apps/web/lib/", "packages/native-core/src/lib/", "packages/e2ee/src/"]),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isObjectLiteralExpression(node)) return null;
        const keys = node.properties.map((property) => property.name?.getText() ?? "");
        const plaintext = keys.filter((key) => PLAINTEXT_CONTENT_KEYS.has(key));
        const encrypted = keys.some((key) => /^(encrypted|ciphertext)/i.test(key));
        return plaintext.length > 0 && encrypted
          ? `payload mixes plaintext ${plaintext.join("/")} with ciphertext; send ciphertext only (encryptEventContentRequest/encryptNameRequest)`
          : null;
      }),
    examples: {
      path: "packages/calendar-client/src/events.ts",
      bad: ["const body = { encryptedContent, title: input.title };"],
      good: ["const body = { encryptedContent, startTime };", "const view = { title: decrypted.title, color };"],
    },
  },
  {
    id: "client-safe-logging",
    summary: "Web and native code log only static strings to the console; user data never reaches console output.",
    files: appSourceUnder(CLIENT_SOURCE),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
        if (node.expression.expression.getText() !== "console") return null;
        return node.arguments.every(isStaticString)
          ? null
          : `console.${node.expression.name.text} with dynamic arguments; log a static message or report through the scrubbed error reporter`;
      }),
    examples: {
      path: "apps/native-mail/src/lib/mail/sync.ts",
      bad: ["console.error(error);", "console.log(`subject ${message.subject}`);"],
      good: ['console.warn("Mail sync paused");'],
    },
  },
  {
    id: "secure-email-html",
    summary: "Raw HTML is only inserted by the reviewed sanitizing renderers, and frames never allow scripts.",
    files: appSourceUnder([...CLIENT_SOURCE, "packages/mail-reader/src/"]),
    check: (file) =>
      find(file, (node) => {
        if (ts.isJsxAttribute(node) && node.name.getText() === "dangerouslySetInnerHTML") {
          return "dangerouslySetInnerHTML outside a reviewed sanitizing renderer; render mail through @workspace/mail-reader (prepareMailReader/buildReaderFrameDocument) and allow-comment the boundary";
        }
        if (ts.isStringLiteralLike(node) && /\ballow-scripts\b/.test(node.text)) return "sandbox allows scripts; email frames must not run scripts";
        return null;
      }),
    examples: {
      path: "apps/web/components/mail/message-body.tsx",
      bad: ["const a = <div dangerouslySetInnerHTML={{ __html: message.html }} />;", 'const b = <iframe sandbox="allow-scripts" />;'],
      good: [
        'const c = <iframe sandbox="allow-same-origin" srcDoc={buildReaderFrameDocument(frame)} />;',
        "{/* repo-rules-allow secure-email-html: input is sanitized by prepareMailReader */}\nconst d = <div dangerouslySetInnerHTML={{ __html: safe }} />;",
      ],
    },
  },
  {
    id: "query-key-factory",
    summary: "Query keys come from a key factory (`*query-keys.ts`), never inline arrays held in locals.",
    files: (file) => appSourceUnder(CLIENT_SOURCE)(file) && !isQueryKeyFactory(file),
    check: (file) => {
      const unwrap = (node: ts.Node | undefined): ts.Node | undefined => (node && ts.isAsExpression(node) ? node.expression : node);
      const inlineKeyLocals = new Set<string>();
      walk(file.ast(), (node) => {
        if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return;
        if (!(ts.isVariableDeclarationList(node.parent) && node.parent.flags & ts.NodeFlags.Const)) return;
        const initializer = unwrap(node.initializer);
        if (initializer && ts.isArrayLiteralExpression(initializer)) inlineKeyLocals.add(node.name.text);
      });
      const heldKey = (node: ts.Node | undefined) => {
        const expression = unwrap(node);
        return expression && ts.isIdentifier(expression) && inlineKeyLocals.has(expression.text) ? expression.text : null;
      };
      return find(file, (node) => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === "queryKey") {
          const expression = unwrap(node.initializer);
          if (expression && ts.isArrayLiteralExpression(expression)) return "inline query key array; add it to the query-key factory";
          const local = heldKey(node.initializer);
          if (local) return `query key is an inline array held in ${local}; move it to the query-key factory`;
        }
        if (ts.isCallExpression(node) && QUERY_KEY_METHODS.has(calleeName(node) ?? "")) {
          const [first] = node.arguments;
          const expression = unwrap(first);
          if (expression && ts.isArrayLiteralExpression(expression)) return `inline query key passed to ${calleeName(node)}; use the query-key factory`;
          const local = heldKey(first);
          if (local) return `inline query key held in ${local} passed to ${calleeName(node)}; move it to the query-key factory`;
        }
        return null;
      });
    },
    examples: {
      path: "apps/web/hooks/use-events.ts",
      bad: ['useQuery({ queryKey: ["events", range], queryFn });', 'queryClient.setQueryData(["events"], next);', 'const k = ["settings", userId] as const;\nuseQuery({ queryKey: k, queryFn });'],
      good: ["useQuery({ queryKey: calendarQueryKeys.events(range), queryFn });", "const k = PUSH_DEVICES_QUERY_KEY;\nuseQuery({ queryKey: k, queryFn });"],
    },
  },
  {
    id: "query-domain-hooks",
    summary: "useQuery/useMutation live in named `use*` domain hooks; components consume hooks.",
    files: appSourceUnder(CLIENT_SOURCE),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !QUERY_PRIMITIVES.has(node.expression.text)) return null;
        const owner = enclosingFunctionName(node);
        return owner && /^use[A-Z0-9]/.test(owner)
          ? null
          : `${node.expression.text} called in ${owner ?? "a non-hook scope"}; move it into a use* domain hook`;
      }),
    examples: {
      path: "apps/web/components/inbox.tsx",
      bad: ["export function Inbox() { const q = useQuery(options); return null; }"],
      good: ["export function useInbox() { return useQuery(options); }", "export const useSend = () => useMutation({ mutationFn });"],
    },
  },
  {
    id: "no-blanket-invalidate",
    summary: "Invalidate the precise key; never invalidate or refetch every query.",
    files: appSourceUnder(CLIENT_SOURCE),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isCallExpression(node) || !["invalidateQueries", "refetchQueries", "resetQueries"].includes(calleeName(node) ?? "")) return null;
        const [filters] = node.arguments;
        const blanket = !filters || (ts.isObjectLiteralExpression(filters) && !filters.properties.some((p) => ["queryKey", "predicate"].includes(p.name?.getText() ?? "")));
        return blanket ? `${calleeName(node)} without a queryKey refetches everything; pass the precise key` : null;
      }),
    examples: {
      path: "apps/web/hooks/use-events.ts",
      bad: ["await queryClient.invalidateQueries();", "queryClient.refetchQueries({ type: 'active' });"],
      good: ["await queryClient.invalidateQueries({ queryKey: calendarQueryKeys.events(range) });"],
    },
  },
  {
    id: "timezone-safe-calendar-code",
    summary: "Event times use calendar-core zoned helpers, never local Date setters or date-fns local-day/format helpers.",
    files: sourceUnder([
      "apps/web/components/event-editor/",
      "apps/web/hooks/use-calendar-",
      "apps/native-calendar/src/components/event/",
      "apps/native-calendar/src/hooks/use-event-",
      "packages/calendar-core/src/",
      "packages/calendar-ics/src/",
    ]),
    check: (file) =>
      find(file, (node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith("date-fns")) {
          const names = node.importClause?.namedBindings;
          const local = names && ts.isNamedImports(names) ? names.elements.map((e) => (e.propertyName ?? e.name).text).filter((n) => LOCAL_TIME_IMPORTS.has(n)) : [];
          return local.length > 0 ? `date-fns ${local.join(", ")} use the machine timezone; use calendar-core zoned helpers` : null;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^set(Hours|Minutes|Seconds|Milliseconds|Date|Month|FullYear)$/.test(node.expression.name.text)) {
          return `Date.${node.expression.name.text} uses the machine timezone; use wallClockToUtc/utcToPickerDate (allow-comment picker wall-clock carriers)`;
        }
        return null;
      }),
    examples: {
      path: "apps/web/components/event-editor/time-row.tsx",
      bad: ['import { startOfDay, format } from "date-fns";', "start.setHours(9, 0, 0, 0);"],
      good: ['import { addMinutes } from "date-fns";\nconst end = wallClockToUtc(day, "09:00", timezone);'],
    },
  },
  {
    id: "api-path-ids",
    summary: "Values interpolated into an `/api/` path are wrapped in encodeURIComponent, so an id from a link cannot leave its path segment.",
    files: appSourceUnder([...CLIENT_SOURCE, "packages/calendar-client/src/"]),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isTemplateExpression(node) || !node.head.text.startsWith("/api/")) return null;
        let inQuery = node.head.text.includes("?");
        for (const span of node.templateSpans) {
          const encoded = ts.isCallExpression(span.expression) && span.expression.expression.getText() === "encodeURIComponent";
          if (!inQuery && !encoded) return `\${${span.expression.getText()}} in an /api/ path; wrap it in encodeURIComponent`;
          inQuery ||= span.literal.text.includes("?");
        }
        return null;
      }),
    examples: {
      path: "packages/calendar-client/src/events.ts",
      bad: ["const path = `/api/events/${id}/rsvp`;"],
      good: ["const path = `/api/events/${encodeURIComponent(id)}?scope=${scope}`;"],
    },
  },
  {
    id: "secure-store-options",
    summary: "Every SecureStore write names its keychain class; without options an item joins phone backups and moves to other phones.",
    files: appSourceUnder(NATIVE_BUNDLED_SOURCE),
    check: (file) =>
      find(file, (node) =>
        ts.isCallExpression(node) && /^SecureStore\??\.setItem(Async)?$/.test(node.expression.getText()) && node.arguments.length < 3
          ? "SecureStore write without options; pass DEVICE_ONLY from native-core secure-store-chunked"
          : null,
      ),
    examples: {
      path: "packages/native-core/src/lib/push-notifications.ts",
      bad: ["await SecureStore.setItemAsync(key, value);", "SecureStore.setItem(key, value);"],
      good: ["await SecureStore.setItemAsync(key, value, DEVICE_ONLY);", "authSecureStore.setItem(key, value);"],
    },
  },
  {
    id: "hermes-safe-builtins",
    summary: "Code the native apps bundle uses no built-in the shipped Hermes lacks (packages/native-core/hermes-missing-builtins.ts) outside a typeof feature check.",
    files: appSourceUnder(NATIVE_BUNDLED_SOURCE),
    check: (file) =>
      find(file, (node) => {
        if (!ts.isPropertyAccessExpression(node) || ts.isTypeOfExpression(node.parent)) return null;
        const access = `${node.expression.getText()}.${node.name.text}`;
        if (HERMES_MISSING_STATICS.has(access)) return `${access} is missing from the app's Hermes and crashes the native app; feature-detect it with typeof`;
        return HERMES_MISSING_METHODS.has(node.name.text)
          ? `.${node.name.text}() is missing from the app's Hermes and crashes the native app; use a supported alternative such as [...items].sort()`
          : null;
      }),
    examples: {
      path: "packages/calendar-core/src/participants.ts",
      bad: ["const sorted = participants.toSorted(byName);", "const byDay = Object.groupBy(events, dayKey);", 'const label = new Intl.RelativeTimeFormat().format(-1, "day");'],
      good: ["const sorted = [...participants].sort(byName);", 'const relative = typeof Intl.RelativeTimeFormat === "function";'],
    },
  },
];
