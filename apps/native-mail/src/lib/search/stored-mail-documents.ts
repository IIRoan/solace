import { unknownPrivateSearchCoverage } from "@workspace/calendar-core";
import { getActiveE2eeSession } from "@workspace/native-core/lib/e2ee-session";
import { readNativeTitleIndexSnapshot } from "./private-title-index";

export async function loadStoredMailDocuments() {
  const accountId = getActiveE2eeSession()?.userId;
  // While the index builds or recovers this finds nothing, rather than sending the words to the server.
  const snapshot = accountId
    ? await readNativeTitleIndexSnapshot(accountId).catch(() => null)
    : null;
  const documents = (snapshot?.documents ?? []).filter(
    (document) => document.source === "mail",
  );

  return { documents, coverage: snapshot?.coverage ?? unknownPrivateSearchCoverage() };
}
