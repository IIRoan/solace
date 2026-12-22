# Mail reader sheet

How the list and the reader sheet are laid out, how a conversation slides in like a drawer with its header while the rest loads, and how content eases in without moving anything. Read this before touching the list/reader layout or its motion. Most of the rules exist because an earlier sliding reader stuttered in Firefox on Linux.

## Files

| File | Role |
| --- | --- |
| `mail-reader-transition.ts` | The list column width, the drawer timing (`MAIL_READER_DRAWER_MS`) and the content fade (`fadeInMailReaderContent`). Change timing here only. |
| `mail-reader-layer.tsx` | `useMailReaderDrawer` and `MailReaderLayer`: one surface per conversation, shown at once, slid across the empty reader on open, swapped in place on a switch and slid off on close. On phones the same layer rises from the bottom, and its handle drags it closed. |
| `mail-app-main-layout.tsx` | The row on the bare canvas: the list column, then the reader. |
| `mail-app-list-column.tsx` | The list on the canvas at `MAIL_LIST_WIDTH_CLASS`: `WorkspaceHeader`, the mailbox title and menu, the rows and the next event. |
| `mail-app-detail-pane.tsx` | The rest of the row (over the list on phones); shows the open conversation's layer, full compose, or the empty state, each on its own raised sheet. |
| `../message-reader/message-reader-shell.tsx` | The open mail's sheet and, from 1400px (`use-mail-details-beside.ts`), the details sheet beside it (`message-reader-details.tsx`). |
| `../../../hooks/use-mail-app.ts` | `isSelectedConversationReady`: the thread (a `useQuery` on `mailQueryKeys.threadMessages`), the body, its decryption and the earlier messages' previews are in. Until it first is, the reader gets `loading.conversation`. |
| `../message-reader/message-reader-body.tsx` | Pulsing lines (`MessageBodyPending`) while the conversation or another message in the thread loads or decrypts, then a fade in place. |
| `../message-reader/reader-loading.tsx` | `ReaderProgressLine`, the accent line along the top of the sheet while a body loads or decrypts, and the pulsing `ReaderSkeleton` shapes. |
| `../message-reader/html-email-renderer.tsx` | Keeps the iframe hidden over a matching surface until its document loads, then fades it in. |

## Layout

- On desktop the list and the reader are always both on screen: the list on the bare canvas, the reader as rounded `bg-card` sheets beside it, with space instead of a divider. The list keeps its width and the reader fills the rest of the row, so opening, switching or closing a message never moves the list.
- From 1400px the reader is two sheets: the mail, and its details at `clamp(320px, 28.5%, 372px)`. Both lie in the conversation's layer, which paints the canvas between them and slides as one block.
- With nothing open the reader shows its empty state (a greeting, "Nothing open" with what is unread there, and the next event). A closing conversation slides off over it.
- Phones show the list; an open message is a sheet over it that stops short of the top, so the edge of the list stays visible. The list is inert behind it.

## Text easing in without layout shift

- **Opening.** Each conversation (keyed by thread) gets its own `MailReaderLayer`, shown at once. Its title, sender and person come from the list row, so they are right from the first frame; until `isSelectedConversationReady` first turns true the body is pulsing lines (`MessageBodyPending`), the details sheet pulses where its files and conversation will be, and a thin accent line runs along the top of the sheet (`ReaderProgressLine`, which fades in after 120ms so quick loads never flash it). Then the body fades in place. From the empty state the layer slides across the full width from the right edge (240ms); on phones it rises from the bottom at the same pace. A thread opened before comes from the query cache, so it opens ready while it refreshes.
- **Switching.** The next conversation replaces the one on screen at once, with no slide, and loads the same way. Without its details beside, a thread's earlier messages join the stack above the open one when the thread arrives.
- **Closing.** The layer slides off the way it came, at the same pace and easing as the slide in; dragged down by its handle, it leaves from under the finger. It waits for the empty state's first paint, so its first frames aren't dropped. Reopening it mid-slide brings it straight back.
- **Messages inside a thread.** Picking an earlier message loads or decrypts its body in place under the same progress line and pulsing lines, and the body fades in when it arrives.
- **Iframe.** An iframe paints nothing until its document loads. The frame is transparent on the page (`mailBodySurfaceClassName` gives a mail kept light its own light surface) and stays at `opacity-0` until the first `load`, when it takes the mail's own height and fades in. `HtmlEmailRenderer` is keyed by message id, so each message fades in once. Quoted text is shown and hidden inside the loaded frame (`connectMailReaderFrame` in `@workspace/mail-reader`); loading remote images or switching the look reloads the frame in place without a fade.
- All of the nested fades go through `fadeInMailReaderContent`. It holds the fade until the content has painted (`playAfterPaint`), and skips it when motion is reduced, the content sits in an `[inert]` subtree (a layer still loading or sliding out), or its layer (`[data-mail-reader-content]`) is sliding in (checked again when the fade would start, because the slide is held for its first paint too). Content that arrives during the slide just appears inside the moving block.

## Rules that keep it smooth in Firefox

1. **Only animate `translate` and `opacity`.** Firefox runs these on the compositor, so they stay smooth while React and layout keep the main thread busy. Never animate the width of the list or the reader.
2. **Fade after paint.** Heavy content (a decrypted body, an iframe) renders first and fades once painted, so its first frame is never dropped.
3. **Use WAAPI (`element.animate`), not GSAP.** GSAP writes inline styles from the main thread every frame; WAAPI opacity runs on the compositor.
4. **Anything inside the reader that needs `position: fixed` uses a portal** (Radix components already do), because the surfaces clip their overflow.

## Changing it safely

- Change the fade duration and easing only in `mail-reader-transition.ts`.
- The reader slides only with `transform` and `opacity` inside its fixed surface. Don't reintroduce a reader or list that changes width when a message opens; that layout shift is what this layout removes.
- Keep the `usePrefersReducedMotion` guards.
- Tests: `__tests__/components/mail-app.test.tsx` covers the empty state, closing a message and showing a conversation's header before its thread has loaded; `mail-reader-layer.test.tsx` covers the drawer.
