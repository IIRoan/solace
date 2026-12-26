# Repo rules

Offline, deterministic checks for the rules in `AGENTS.md`. `bun run check:rules` (part of `bun run lint` and CI) runs them over every tracked and new, non-ignored file.

```sh
bun run check:rules                         # whole repo
bun run check:rules --counts                # violations per rule
bun run check:rules --rule=theme-tokens-only apps/web/components/foo.tsx
```

## Exceptions

When a finding is a reviewed, legitimate exception, put this on the reported line or the line above:

```ts
// repo-rules-allow <rule-id>: <why this is safe>
```

In JSX use `{/* repo-rules-allow <rule-id>: <why> */}`, in CSS `/* repo-rules-allow <rule-id>: <why> */`. The reason is required. Never use it to silence a real violation; fix the code instead. For `type-escape-hatches`, any comment on the same or previous line that explains the guarantee is enough (AGENTS.md §5).

## Adding a rule

Add it to the matching module (`repository`, `comments`, `client`, `typescript`, `react`, `ui`), give it `examples.bad` and `examples.good` (the runner self-tests them before every scan and fails if a bad example passes or a good one is reported), add a row below, and fix or allow-comment every existing violation in the same change.

## Rules

| Rule | Checks |
| --- | --- |
| `native-deployment-config` | Native service URLs derive from shared runtime configuration; EAS profiles and mobile workflows do not repeat deployment variables. |
| `forbidden-dependencies` | Workspace manifests must not depend on banned mail, analytics, error-reporting, state, validation, HTTP, date, motion, or CSS-in-JS libraries. |
| `no-pii-tracking-config` | Error reporting never sends default PII, never enables IP tracking, and the query cache is never persisted. |
| `no-committed-secrets` | Only `.env*.example` files (and the public web production env) and no private keys may be committed. |
| `workflow-bun` | Run TypeScript and tests with Bun. Request Node.js through `setup-workspace` with `node-for` when a tool needs it. |
| `pinned-workflow-actions` | Every `uses:` in a workflow or composite action references a local path or a full 40-character commit SHA. |
| `no-alternate-mail-transport` | Mail runs over JMAP only: no SMTP/IMAP/POP3 URLs or Resend, and the provisioning token stays in the admin client. |
| `zod-namespace-import` | Zod is imported as `import * as z`; a named `z` import keeps all of Zod, its locales included, in every page and the mail worker. |
| `comments-one-line` | Every comment, including JSDoc, is a single line: no multi-line blocks, no `//` pair wrapping one sentence. |
| `no-commented-out-code` | Delete dead code instead of commenting it out. |
| `todos-need-owner` | TODO, FIXME, HACK, and XXX comments name an owner `TODO(name)` or reference an issue. |
| `client-api-boundary` | App code reaches Solace APIs through `@workspace/calendar-client`; raw `fetch`/`XMLHttpRequest` needs an allow comment naming the protocol. |
| `api-path-ids` | Values interpolated into an `/api/` path are wrapped in `encodeURIComponent`, so an id from a link cannot leave its path segment. |
| `e2ee-client-content` | Payloads never carry plaintext title/description/location/name next to ciphertext. |
| `client-safe-logging` | Web and native code log only static strings to the console. |
| `secure-email-html` | Raw HTML is only inserted by reviewed sanitizing renderers, and frames never allow scripts. |
| `query-key-factory` | Query keys come from a `*query-keys.ts` factory, never inline arrays. |
| `query-domain-hooks` | `useQuery`/`useMutation` live in named `use*` domain hooks. |
| `no-blanket-invalidate` | Invalidate the precise key; never invalidate or refetch every query. |
| `timezone-safe-calendar-code` | Event times use calendar-core zoned helpers, never local `Date` setters or date-fns local-day/format helpers. |
| `secure-store-options` | Every `SecureStore` write names its keychain class (`DEVICE_ONLY` in native-core `secure-store-chunked.ts`); without options an item joins phone backups and moves to other phones. |
| `hermes-safe-builtins` | Code the native apps bundle uses no built-in the shipped Hermes lacks (`packages/native-core/hermes-missing-builtins.ts`) outside a `typeof` feature check. |
| `type-escape-hatches` | `any`, `as unknown as`, and non-null `!` need an explaining comment; `@ts-ignore`/`@ts-nocheck` are banned. |
| `typescript-untrusted-input` | `JSON.parse` and `response.json()` results are validated, not cast to a domain type. |
| `typescript-null-safety` | `Array.find` results are checked or optional-chained before they are dereferenced. |
| `async-promise-handling` | `void promise` does not handle rejection; attach `.catch` or await it. |
| `react-effect-lifecycle` | Effects that install listeners, intervals, subscriptions, or observers return a cleanup. |
| `directive-prologue` | Module-level React directives are unparenthesised strings before imports and other code. |
| `react-effect-purpose` | An effect that only calls state setters is derived state; compute it in render or the handler. |
| `react-component-boundaries` | Components are defined at module scope, never inside another component. |
| `react-immutable-state` | Never mutate React state or query data in place. |
| `wcag-accessible-names` | WCAG 1.1.1/4.1.2: images have alt text; icon-only buttons and links have an accessible name. |
| `wcag-keyboard-access` | WCAG 2.1.1/2.4.3: clickable non-interactive elements need a role and key handler; no positive `tabIndex`. |
| `wcag-visible-focus` | WCAG 2.4.7: `outline-none` requires a `focus-visible:` style on the same element. |
| `wcag-allow-zoom` | WCAG 1.4.4: never disable pinch zoom or cap the viewport scale. |
| `native-app-theme` | Native code asks `useTheme().isDark`, never React Native's `useColorScheme`: the theme picked in Solace may differ from the phone's. |
| `theme-tokens-only` | Colors come from theme tokens: no hex/rgb/hsl literals, raw palette or white/black classes, gradients, or backdrop blur outside palette and email-template files. |
| `modal-content-padding` | Modal surfaces inset their content: `DialogHeader`/`DialogFooter` (like the Sheet and Drawer slots) pad themselves, and a title, description or raw element placed directly in `DialogContent` (or a title in `SheetContent`/`DrawerContent`) needs `px-*`/`p-*` padding or `sr-only`. |
| `list-row-spacing` | Rows that highlight on hover, focus or selection sit at least 4px apart (`gap-1` on the list, like the mail list's `ROW_GAP`), so a hovered row never touches the selected one. A list inside a component (such as `PaletteSection`) is that component's job. |
| `motion-compositor-only` | Motion animates only transform/opacity: no `transition-all`, layout transitions or keyframes; `dvh` not `100vh`; a press scale is exactly 0.96. |
| `motion-shared-helpers` | WAAPI via `@workspace/ui/lib/motion`, no GSAP (its license is not AGPL-compatible), no `motion/react`, no `LayoutAnimation`, native driver for core `Animated`. |
| `toast-helper` | Web toasts come from `@workspace/ui/lib/toast`, which gives errors and toasts with an action 8 seconds; never import `toast` from `sonner`. |
| `motion-after-paint` | Entrances wait for their content to paint: `afterPaint` (calendar-core) instead of nested `requestAnimationFrame`, `useFadeInAfterPaint` instead of Reanimated `entering` presets. |
| `motion-reduced-motion` | Stylesheets that declare animations honor `prefers-reduced-motion`. |
