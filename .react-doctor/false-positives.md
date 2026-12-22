# React Doctor false positives

Patterns that fire diagnostics but are safe to suppress.

## Issue #25: remaining error diagnostics in React Doctor 0.9.22

These findings remain visible in the scan; no scanner rules are disabled for them.

- `effect-needs-cleanup`, `apps/native-calendar/src/components/calendar/useCurrentDateTime.ts`: the returned cleanup clears both the initial timeout and the interval that its callback starts.
- `effect-needs-cleanup`, `apps/web/components/mail/message-list/message-list-virtualized.tsx`: the scroll/resize effect clears `loadMoreTimerRef` through its captured ref, removes its listener, and disconnects its observer.
- `effect-needs-cleanup`, `apps/web/hooks/use-mail-realtime.ts`: all paths after constructing an EventSource return cleanup that removes both listeners and closes it; paths without a source only have the initial sync. Late sync results are guarded by `closed`, with account-switch and disabled-state regressions in `use-mail-realtime.test.tsx`.
- `effect-needs-cleanup`, `packages/ui/src/hooks/use-cycling-message.ts`: cleanup clears the initial delay and interval and calls `stopTransition`, which clears the nested transition timeout. Its existing lifecycle tests exercise cleanup.
- `effect-needs-cleanup`, `packages/ui/src/hooks/use-event-visibility.ts`: the returned layout-effect cleanup disconnects the observer stored in `observerRef`, including Strict Mode restarts.
- `no-hydration-branch-on-browser-global`, `apps/web/app/(app)/login/_content.tsx`: the passkey support snapshot can differ, but the only markup branch using it is also guarded by `requiresPasskeyStepUp`, initially false on both server and client. That flag changes after authentication checks in effects or event handlers.

## react-doctor/no-giant-component — native AuthProvider

- **File**: `packages/native-core/src/providers/AuthProvider.tsx` (`AuthProvider`)
- **Why FP**: `AuthProvider` is a single auth context surface (session hydrate,
  email/passkey sign-in, sign-out, step-up, header helpers). Splitting would
  fragment tightly coupled session state transitions without a reusable seam —
  tests target the exported provider. Same pattern as web `LoginFormBody`.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/providers/AuthProvider.tsx`.

## react-doctor/no-set-state-after-await-in-effect — native AuthProvider bootstrap

- **File**: `packages/native-core/src/providers/AuthProvider.tsx` (session `useEffect`)
- **Why FP**: The mount effect already gates every post-`await` setter behind an
  `ignore` flag cleared in the effect cleanup. Overlapping dependency re-runs
  cannot commit stale session state. The static rule still matches the
  await-then-set pattern and does not treat the ignore guard as sufficient.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/providers/AuthProvider.tsx`.

## react-doctor/no-giant-component — native E2eeProvider

- **File**: `packages/native-core/src/providers/E2eeProvider.tsx` (`E2eeProvider`)
- **Why FP**: Network/crypto helpers and the `IE2eeProvider` implementation
  live in `src/lib/native-e2ee-provider.ts`; what remains (~350 lines) is the
  bootstrap state machine (generation guard, pending-bootstrap promise, session
  ref, pending sign-in password). Splitting it further would spread one race
  guard across files. Same reasoning as `AuthProvider`.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/providers/E2eeProvider.tsx`.

## react-doctor/rn-prefer-expo-image — AttachmentPreviewModal

- **File**: `apps/native-mail/src/components/mail/AttachmentPreviewModal.tsx`
- **Why FP**: `expo-image` is not a dependency and we avoid new deps. The image
  is a single local `file://` URI from the attachment cache shown once in a
  preview modal, so expo-image's disk/memory caching and placeholders add
  nothing.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/components/mail/AttachmentPreviewModal.tsx`.

## react-doctor/only-export-components — Next.js page metadata

- **Files**: `apps/web/app/(app)/calendar/page.tsx`, `apps/web/app/(app)/mail/page.tsx`
  (same pattern as `app/(app)/login/page.tsx`, `app/(app)/home/page.tsx`,
  `app/reset-password/page.tsx`, `app/(app)/passkey/native/page.tsx`)
- **Why FP**: App Router pages must colocate `export const metadata` with the
  page component. Splitting the metadata export is not supported; a parent
  `layout.tsx` metadata export does not satisfy `nextjs-missing-metadata`
  (the root layout already defines title/description and the page diagnostic
  still fired). Fast Refresh is not required for this server `page.tsx`.

## react-doctor/rn-no-raw-text

- **Files**: `packages/native-core/src/providers/E2eeProvider.test.tsx`
- **Why FP**: Test files use a JSDOM/jest environment with `react-test-renderer`
  rather than mounting on a real React Native host. Raw strings inside JSX in
  tests do not crash because no native `<Text>` component is rendered.

## react-doctor/rn-no-scroll-state

- **File**: `apps/native-calendar/src/components/event/EventSheet.tsx:580`
- **Why FP**: The `setState` call inside `onScroll` is gated by a ref-based
  edge-detector (`viewScrollAtTopRef.current !== nextAtTop`), so it fires at
  most twice per scroll session (entering / leaving the top region) — not on
  every scroll event.

## react-doctor/only-export-components — shadcn convention

- **Files**: `packages/ui/src/components/ui/badge.tsx`
- **Why FP**: shadcn/ui's component template colocates `xxxVariants` (a
  cva-built helper) with the component itself. Splitting these defeats the
  reason callers import from a single file and is an upstream convention we
  intentionally follow.
- **Note**: `button.tsx` was split (`button-variants.ts`) so Fast Refresh
  stays valid (2026-08-25).

## react-doctor/only-export-components — encryption-status companion re-exports

- **File**: `packages/ui/src/components/calendar/encryption-status.tsx:12–17`
- **Why FP**: The file re-exports utility types and helpers from its companion
  module `./encryption-status-utils` so callers have a single import surface.
  This is the canonical colocation pattern for a component and its associated
  utilities.

## react-doctor/react-compiler-destructure-method — useSearchParams().get()

- **File**: `apps/web/app/(app)/calendar/calendar-link-params.ts` (`readCalendarLinkSearchParams`)
- **Why FP**: `useSearchParams()` returns a `ReadonlyURLSearchParams` object
  where `.get()` is a method requiring `this` context. Destructuring
  `const { get } = useSearchParams()` would produce an unbound function that
  throws at runtime. The correct pattern is `searchParams.get("key")` inside a
  helper that receives the params object (same as `readLoginSearchParams`).

## react-doctor/no-giant-component — LoginForm auth surface

- **File**: `apps/web/app/(app)/login/_content.tsx` (`LoginFormBody`)
- **Why FP**: `LoginFormBody` is a single auth flow (sign-in, sign-up,
  forgot-password, passkey step-up) with shared overlay, validation debouncing,
  and redirect logic. Splitting would fragment tightly coupled state transitions
  without improving testability — tests target the exported `LoginForm` wrapper.
- **Config**: Suppressed via `doctor.config.json` →
  `ignore.overrides` for `**/login/_content.tsx`.

## react-doctor/nextjs-no-use-search-params-without-suspense — login entry wrapper

- **File**: `apps/web/app/(app)/login/login-form-entry.tsx`
- **Why FP**: `LoginForm` only reads search params and renders `LoginFormBody`
  inside `<Suspense>` from `app/(app)/login/page.tsx`. The static rule cannot see the
  parent boundary.

## react-doctor/react-compiler-destructure-method — login entry useSearchParams().get()

- **File**: `apps/web/app/(app)/login/login-form-params.ts` (`readLoginSearchParams`)
- **Why FP**: `ReadonlyURLSearchParams.get()` requires `this` context. Bound via
  `searchParams.get(...)` inside `readLoginSearchParams`, not destructured.

## react-doctor/jsx-no-constructed-context-values — React Compiler memoization

- **Files**: `apps/web/components/calendar-workspace-ready.tsx`
- **Why FP**: Next.js has `reactCompiler: true`. Wrapping context `value` in
  `useMemo`/`useCallback` re-triggers `react-compiler-no-manual-memoization`.
  The compiler auto-memoizes the inline `{ isReady, markReady }` object;
  keeping the memo is noise, not a leak.
- **Note**: `apps/web/app/(app)/calendar/_client.tsx` (`KeyboardPaletteContext`)
  passes a local `keyboardPaletteValue` identifier so this rule does not fire
  on the Provider. React Compiler still memoizes `{ openPalette }`.

## react-doctor/no-event-handler + no-pass-data-to-parent — EventEditor prop sync

- **File**: `apps/web/components/event-editor.tsx`
- **Why FP**: Opening, closing, and `eventToEdit` changes must hydrate
  `useEventForm` (`resetForm` / `loadEventData` / view-mode) and reveal optional
  sections from the loaded event. This is prop→form synchronization, not a
  parent event handler or data lift. The calendar parent already owns
  `eventToEdit`; the editor cannot fetch it independently.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/components/event-editor.tsx`.

## react-doctor/no-cascading-set-state — EventEditor open/load effects

- **File**: `apps/web/components/event-editor.tsx`
- **Why FP**: Rule is retired. Remaining setters (`setEventViewMode` plus one
  batched `setSections`) are the minimum needed to hydrate form chrome when a
  different event is selected. Section flags are a single object update.
- **Config**: Suppressed via `ignore.overrides` for `**/components/event-editor.tsx`.

## react-doctor/no-prop-callback-in-effect + no-pass-data-to-parent — live event preview

- **File**: `apps/web/components/event-editor/event-editor-preview.ts`
- **Why FP**: Popover create/edit paints a ghost event on the calendar while the
  user types. The calendar already owns preview state (`updatePreviewEvent`);
  lifting the full editor form into a shared Provider would duplicate
  `useEventForm`. The effect is deduped with a payload-key ref so it only
  notifies when wall-clock fields actually change.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/event-editor/event-editor-preview.ts`.

## react-doctor/no-giant-component — ComposeForm

- **File**: `apps/web/components/mail/compose-dialog.tsx` (`ComposeForm`)
- **Why FP**: Compose is one surface (recipients, identity/signature swap, body
  editor, attachments, send-guard). Splitting would fragment tightly coupled
  draft state from `useMailCompose` without a new test seam — the exported
  `ComposeDialog` wrapper is the public entry.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/mail/compose-dialog.tsx`.

## react-doctor/no-event-handler — ComposeForm signature identity swap

- **File**: `apps/web/components/mail/compose-dialog.tsx`
- **Why FP**: Changing the From identity must rewrite the embedded signature in
  the current body. That is a context/identity sync into editor content, not a
  parent-owned click handler. The previous identity is tracked in a ref because
  the swap needs both old and new signature sources.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/mail/compose-dialog.tsx`.

## react-doctor/no-danger — ComposeForm signature preview

- **File**: `apps/web/components/mail/compose-dialog.tsx`
- **Why FP**: Below-quote signature preview must render identity HTML. The HTML
  is passed through `sanitizeSignatureHtml` at this boundary (script/style/
  embed tags and `on*` handlers stripped) before `dangerouslySetInnerHTML`.
  The rule cannot see sanitization.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/mail/compose-dialog.tsx`.

## react-doctor/only-export-components — MailCompose bridge helpers

- **File**: `apps/web/components/mail/mail-compose-bridge.ts`
- **Why FP**: Module-level imperative bridge (`getMailComposeBridge`,
  `registerComposeDraftSaver`, etc.) must live outside React components so
  mail hooks and autosave can call compose state without mounting context.
  `mail-compose-context.tsx` now exports only hooks and `MailComposeProvider`.

## react-doctor/no-event-handler — RichTextEditor TipTap prop sync

- **File**: `apps/web/components/mail/rich-text-editor.tsx`
- **Why FP**: `content` and `disabled` are synchronized imperatively via
  `editor.commands.setContent` / `editor.setEditable` in effects because
  TipTap's `useEditor` hook owns editor lifecycle. Callback refs are synced in
  effects so drop/paste handlers always invoke the latest parent callbacks
  without recreating the editor.

## react-hooks-js/incompatible-library — @tanstack/react-virtual

- **File**: `apps/web/components/mail/message-list/message-list-virtualized.tsx`
- **Why FP**: `useVirtualizer` is incompatible with React Compiler memoization.
  Virtualization is isolated in `MessageListVirtualized` with the `"use no memo"`
  directive (file + component) so the rest of the list tree remains
  compiler-friendly. No memo-safe TanStack Virtual replacement exists.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/components/mail/message-list/message-list-virtualized.tsx`.

## react-doctor/prefer-tag-over-role — MessageList row shell

- **File**: `apps/web/components/mail/message-list/message-list-row.tsx`
- **Why FP**: The row shell must remain a non-`<button>` container because it
  nests the avatar selection `<button>`. HTML forbids nested buttons; the row
  uses `role="button"` + keyboard handlers instead. Expanded thread children use
  native `<button>` elements where no nesting occurs.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/mail/message-list/message-list-row.tsx`.

## react-doctor/no-event-handler — MessageList virtualizer + infinite scroll

- **File**: `apps/web/components/mail/message-list/message-list-virtualized.tsx`
- **Why FP**: `useVirtualizer` option callbacks (`estimateSize`, `getScrollElement`,
  `getItemKey`) measure layout; they are not parent click handlers. Scroll/resize
  listeners and virtual-window proximity checks react to viewport position. The
  `selectedMessageId` effect calls `scrollToIndex` because selection can change
  outside this list (search, keyboard, route) and the parent does not own the
  virtualizer. Refs hold the latest `onLoadMore` so subscriptions stay stable.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/mail/message-list/message-list-virtualized.tsx`.

## react-doctor/no-pass-data-to-parent — MessageList virtual proximity load

- **File**: `apps/web/components/mail/message-list/message-list-virtualized.tsx`
- **Why FP**: The effect that calls `scheduleLoadMore` when the last virtual
  item nears the list end triggers pagination inside the list surface. It does
  not lift scroll metrics to a parent — it invokes the existing `onLoadMore`
  callback already passed as a prop.

- **File**: `apps/web/components/mail/recipient-suggest-input.tsx`
- **Note**: Removed `role="listbox"` / `role="option"` in favor of a combobox
  popup (`role="combobox"` on the input, `aria-controls` + labeled suggestion
  buttons). Native `<datalist>` cannot render avatars, sections, or keyboard
  highlight state (2026-06-26).

## react-doctor/no-giant-component — CalendarDndProvider

- **File**: `packages/ui/src/components/calendar/calendar-dnd-context.tsx`
- **Why FP**: `CalendarDndProvider` is a single dnd-kit drag session: sensors,
  start/over/end handlers, overlay preview, and context for active event
  dimensions. Splitting the provider would fragment one coordinated drag
  lifecycle without a reusable seam. The file was only touched to pass
  `EventItem`'s `dragging` prop.
- **Config**: Suppressed via `doctor.config.json` → `ignore.overrides`
  for `**/components/calendar/calendar-dnd-context.tsx`.

## react-doctor/prefer-useReducer — CalendarDndProvider drag session fields

- **File**: `packages/ui/src/components/calendar/calendar-dnd-context.tsx`
- **Why FP**: The `useState` slices (`activeEvent`, `activeId`, `activeView`,
  `currentTime`, dimensions, multi-day width, handle position) update on
  independent dnd-kit callbacks, not as one state machine. A reducer would
  add boilerplate without reducing related-update bugs. Overlay snapshot is
  memoized separately.
- **Config**: Suppressed via `ignore.overrides` for
  `**/components/calendar/calendar-dnd-context.tsx`.

## next-themes React 19 "Encountered a script tag" (not a react-doctor rule)

- **File**: `packages/ui/src/providers/theme-provider.tsx`
- **Why FP**: `next-themes` renders an inline `<script>` (via
  `React.createElement("script", …)`) so the correct theme class is applied
  before hydration (no FOUC). React 19 logs that client-rendered scripts are
  never executed; the script still runs correctly on SSR. Upstream issue:
  https://github.com/pacocoursey/next-themes/issues/385. We filter that
  specific `console.error` in development only (same approach as the shadcn
  Next.js dark-mode docs).
