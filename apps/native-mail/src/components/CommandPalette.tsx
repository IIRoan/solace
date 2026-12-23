import {
  formatMailSearchQuery,
  hasMailSearchConditions,
  parseMailSearchQuery,
  isBodyOnlyMatch,
  privateSearchCoverageText,
  type MailSearchContext,
  type TimeFormat,
  senderLogoDomainFor,
  type MailSearchFilters,
} from "@workspace/calendar-core";
import { useEffect, useRef, useState } from "react";
import { type TextInputInstance } from "react-native";
import { useRouter } from "expo-router";
import { useCommandPalette } from "@workspace/native-core/providers/CommandPaletteProvider";
import { useDeferredSheetAction } from "@workspace/native-core/hooks/use-deferred-sheet-action";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import {
  SheetPageStack,
  useSheetPageStack,
} from "@workspace/native-core/components/sheet/SheetPageStack";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import {
  SheetCenteredState,
  SheetGroup,
  SheetItem,
  SheetScroll,
  SheetSearchField,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { MailFilterPage, MailSearchFilterSection } from "./command-palette/MailSearchFilters";
import { useMailSelection } from "@/providers/MailSelectionProvider";
import { useMailConnection } from "@/hooks/use-mail-connection";
import { useLabels } from "@/lib/mail/use-labels";
import { formatMessageDate } from "@/lib/mail/mail-helpers";
import { mailMessageRoute } from "@/lib/mail-routes";
import { useNativeTitleIndex } from "@/hooks/use-native-title-index";
import {
  mergePaletteSearchResults,
  type NativePaletteSearchResult,
} from "@/lib/search/palette-search";
import { usePaletteMailSearch } from "./command-palette/use-palette-mail-search";

const SEARCH_MIN_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 12;
const RESULT_AVATAR_SIZE = 32;
const SEARCH_HINT = "Search by subject, sender or message text, or type from:, in:, is:unread and more.";
const ROOT_PAGE = "search";
const FILTERS_PAGE = "filters";
/** Waits out the page slide, so the keyboard rises once the filter field is in place. */
const FILTER_FOCUS_DELAY_MS = 300;

/** Search-only drawer over the on-device subject index and live mailbox results. */
export function CommandPalette() {
  const { isOpen, close } = useCommandPalette();
  const { push } = useRouter();
  const inputRef = useRef<TextInputInstance>(null);
  const filterInputRef = useRef<TextInputInstance>(null);
  const pageStack = useSheetPageStack(ROOT_PAGE, isOpen);
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  const titleIndex = useNativeTitleIndex();

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const connection = useMailConnection(isOpen);
  const { runtime, provisioned: mailProvisioned } = connection;
  const { selectedMailboxId } = useMailSelection();
  const { labels } = useLabels({ runtime, enabled: isOpen && mailProvisioned });
  // Folder and label names resolve here on the device; only ids reach the search.
  const searchContext: MailSearchContext = { mailboxes: runtime?.mailboxes ?? [], labels };

  useEffect(() => {
    if (!isOpen) return;
    const timeout = setTimeout(() => inputRef.current?.focus(), 400);
    return () => clearTimeout(timeout);
  }, [isOpen]);

  useEffect(() => {
    const timeout = setTimeout(
      () => setDebouncedQuery(query),
      SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timeout);
  }, [query]);

  const trimmedQuery = debouncedQuery.trim();
  const parsed = parseMailSearchQuery(trimmedQuery, searchContext);
  const operatorSearch = hasMailSearchConditions(parsed);
  // Unusable operators are dropped rather than searched as words.
  const searchText = parsed.unresolved ? parsed.text : trimmedQuery;
  const searchEnabled =
    isOpen && (operatorSearch || searchText.length >= SEARCH_MIN_LENGTH);

  // With the on-device index on, results come only from it, even while it builds, so the words never reach the mail server.
  const searchesLocally = titleIndex.enabled;
  const asksMailbox = searchEnabled && (operatorSearch || !searchesLocally);
  const mailSearch = usePaletteMailSearch(runtime, selectedMailboxId, searchText, {
    enabled: asksMailbox,
    limit: SEARCH_LIMIT,
    parsed,
    searchesLocally,
    timezone,
  });

  const results = searchEnabled
    ? mergePaletteSearchResults({
        // Index hits ignore typed conditions, so an operator search shows only the filtered messages.
        titleDocuments: operatorSearch ? [] : titleIndex.documents,
        query: searchText,
        messages: mailSearch.data?.messages ?? [],
        limit: SEARCH_LIMIT,
      })
    : [];
  const typed = parseMailSearchQuery(query.trim(), searchContext);
  // Filters live in the query as operators, so the field always shows what is searched.
  const setFilters = (filters: MailSearchFilters) =>
    setQuery(formatMailSearchQuery([typed.text, typed.unresolved].filter(Boolean).join(" "), filters.conditions));
  const filterContext = {
    filters: typed.filters,
    onFiltersChange: setFilters,
    accountEmail: runtime?.session?.username,
    timezone,
  };
  const openFilters = () => {
    pageStack.push(FILTERS_PAGE);
    setTimeout(() => filterInputRef.current?.focus(), FILTER_FOCUS_DELAY_MS);
  };

  const { runAfterClose, onCloseComplete } = useDeferredSheetAction(close);

  const handleCloseComplete = () => {
    setQuery("");
    setDebouncedQuery("");
    pageStack.reset();
    onCloseComplete();
  };

  const handleResultPress = (result: NativePaletteSearchResult) =>
    runAfterClose(() => push(mailMessageRoute(result.messageId) as never));

  const searching =
    (query.trim().length >= SEARCH_MIN_LENGTH || hasMailSearchConditions(typed)) &&
    (query.trim() !== trimmedQuery ||
      mailSearch.isFetching ||
      (asksMailbox && connection.connecting) ||
      titleIndex.isIndexing);

  return (
    <BottomSheet
      visible={isOpen}
      onDismiss={close}
      onCloseComplete={handleCloseComplete}
    >
      <SheetPageStack
        state={pageStack}
        renderPage={(pageId) =>
          pageId === FILTERS_PAGE ? (
            <MailFilterPage
              {...filterContext}
              inputRef={filterInputRef}
              searchContext={searchContext}
              currentMailboxId={selectedMailboxId}
            />
          ) : (
            <SheetScroll>
              <SheetSearchField
                inputRef={inputRef}
                value={query}
                onChangeText={setQuery}
                placeholder="Search mail"
                accessibilityLabel="Search mail"
                testID="mail-search-input"
              />

              <MailSearchFilterSection {...filterContext} issues={typed.issues} onAddFilter={openFilters} />

              {results.length > 0 ? (
                <SheetSection
                  title="Messages"
                  footer={
                    titleIndex.enabled
                      ? privateSearchCoverageText(titleIndex.coverage)
                      : undefined
                  }
                >
                  <SheetGroup>
                    {results.map((result) => (
                      <SheetItem
                        key={result.id}
                        leading={
                          <IdentityAvatar
                            email={result.message.from?.[0]?.email}
                            name={result.from}
                            logoDomain={senderLogoDomainFor(result.message.from?.[0]?.email, result.message)}
                            size={RESULT_AVATAR_SIZE}
                          />
                        }
                        label={result.title || "(no subject)"}
                        detail={searchResultDetail(result, { timeFormat, timezone })}
                        onPress={() => handleResultPress(result)}
                      />
                    ))}
                  </SheetGroup>
                </SheetSection>
              ) : !searchEnabled && !searching ? (
                <SheetCenteredState message={SEARCH_HINT} />
              ) : searching ? (
                <SheetCenteredState loading message="Searching…" />
              ) : asksMailbox && (connection.failed || mailSearch.isLoadingError) ? (
                <LoadError
                  title="Couldn't search your mail"
                  onRetry={connection.failed ? connection.retry : () => mailSearch.refetch()}
                />
              ) : (
                <SheetSection
                  footer={
                    titleIndex.enabled
                      ? privateSearchCoverageText(titleIndex.coverage)
                      : undefined
                  }
                >
                  <SheetCenteredState
                    message={
                      titleIndex.pendingBodies > 0
                        ? `No matches yet. Still indexing message text (${titleIndex.pendingBodies} left).`
                        : "No matches in indexed mail."
                    }
                  />
                </SheetSection>
              )}
            </SheetScroll>
          )
        }
      />
    </BottomSheet>
  );
}

function searchResultDetail(
  result: NativePaletteSearchResult,
  options: { timeFormat: TimeFormat; timezone?: string },
): string | undefined {
  if (isBodyOnlyMatch(result.matchedFields) && result.snippet) {
    return result.snippet;
  }
  const date = formatMessageDate(result.timestamp, options);
  return [result.from, date].filter(Boolean).join(" · ") || undefined;
}
