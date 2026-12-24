import { useQuery } from "@tanstack/react-query";
import {
  listCidPictures,
  mailKeys,
  runTasksWithConcurrencyLimit,
  showCidPictures,
  type CidPicturePart,
  type JmapEmailMessage,
} from "@workspace/calendar-core";

type DownloadPicture = (part: CidPicturePart) => Promise<Uint8Array>;

/** Each picture is read as its own part, so the mail's text and files stay as the server decoded them. */
export async function loadMailPictures(message: JmapEmailMessage, parts: CidPicturePart[], download: DownloadPicture) {
  const loaded = new Map<CidPicturePart, Uint8Array>();
  const contents = await runTasksWithConcurrencyLimit(parts.map((part) => () => download(part).catch(() => null)), 3);
  for (const [index, part] of parts.entries()) {
    const content = contents[index];
    if (content) loaded.set(part, content);
  }
  if (loaded.size === 0) throw new Error("No picture could be loaded.");
  return showCidPictures(message, loaded);
}

/** The HTML of an open unencrypted mail with its `cid:` pictures in place; null while they load or when it has none. */
export function useMailPictures(message: JmapEmailMessage | null, download: DownloadPicture | null) {
  const parts = message ? listCidPictures(message) : [];
  const { data, isLoading } = useQuery({
    queryKey: mailKeys.pictures(message?.id ?? ""),
    queryFn: () => (message && download ? loadMailPictures(message, parts, download) : null),
    enabled: Boolean(download) && parts.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  return { pictures: data ?? null, isLoading };
}
