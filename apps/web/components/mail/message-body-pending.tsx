"use client";

import { READER_BLOCK_PADDING_CLASS, mailBodySurfaceClassName } from "./message-reader/constants";
import { ReaderSkeleton, SkeletonBar } from "./message-reader/reader-loading";

/** A greeting, two paragraphs and a sign-off; a line without a width is the space between paragraphs. */
const LINES = [
  { id: "greeting", width: "18%" },
  { id: "first-a", width: "96%" },
  { id: "first-b", width: "91%" },
  { id: "first-c", width: "72%" },
  { id: "break-a", width: null },
  { id: "second-a", width: "94%" },
  { id: "second-b", width: "63%" },
  { id: "break-b", width: null },
  { id: "sign-off", width: "38%" },
];

/** Lines standing in for a message while it loads or decrypts; the text fades in over them. */
export function MessageBodyPending({
  isDark = false,
  label = "Decrypting message…",
}: {
  isDark?: boolean;
  label?: string;
}) {
  return (
    <div aria-busy className={mailBodySurfaceClassName(isDark)}>
      <output className="sr-only">{label}</output>
      <ReaderSkeleton className={`${READER_BLOCK_PADDING_CLASS} flex flex-col gap-2.5`}>
        {LINES.map(({ id, width }) =>
          width ? <SkeletonBar key={id} width={width} /> : <span key={id} className="h-1.5" />,
        )}
      </ReaderSkeleton>
    </div>
  );
}
