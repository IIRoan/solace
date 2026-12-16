import type { Schema } from "@workspace/api-contracts";
import { LIST_STAGES, type ListItemContent, type ListStage } from "./lists";
import * as z from "./zod";

export type ListStreamingService = Schema<"ListStreamingService">;
export type ListWhereToWatchRequest = Schema<"ListWhereToWatchRequest">;

export const LIST_WHERE_TO_WATCH_QUERY_KEY = ["lists", "where-to-watch"] as const;

export const LIST_STREAMING_SERVICES = ["netflix", "primeVideo", "crunchyroll"] as const satisfies readonly ListStreamingService[];

export const LIST_STREAMING_SERVICE_LABELS: Record<ListStreamingService, string> = {
  netflix: "Netflix",
  primeVideo: "Prime Video",
  crunchyroll: "Crunchyroll",
};

const LIST_STREAMING_SERVICE_SEARCH: Record<ListStreamingService, string> = {
  netflix: "https://www.netflix.com/search?q=",
  primeVideo: "https://www.primevideo.com/search/?phrase=",
  crunchyroll: "https://www.crunchyroll.com/search?q=",
};

/** Where to watch is checked only in these regions, the ones JustWatch covers. */
export const LIST_COUNTRIES = [
  ["AR", "Argentina"], ["AU", "Australia"], ["AT", "Austria"], ["BE", "Belgium"], ["BO", "Bolivia"],
  ["BR", "Brazil"], ["BG", "Bulgaria"], ["CA", "Canada"], ["CL", "Chile"], ["CO", "Colombia"],
  ["CR", "Costa Rica"], ["HR", "Croatia"], ["CY", "Cyprus"], ["CZ", "Czechia"], ["DK", "Denmark"],
  ["DO", "Dominican Republic"], ["EC", "Ecuador"], ["EG", "Egypt"], ["SV", "El Salvador"], ["EE", "Estonia"],
  ["FI", "Finland"], ["FR", "France"], ["DE", "Germany"], ["GR", "Greece"], ["GT", "Guatemala"],
  ["HN", "Honduras"], ["HK", "Hong Kong"], ["HU", "Hungary"], ["IS", "Iceland"], ["IN", "India"],
  ["ID", "Indonesia"], ["IE", "Ireland"], ["IL", "Israel"], ["IT", "Italy"], ["JM", "Jamaica"],
  ["JP", "Japan"], ["KE", "Kenya"], ["LV", "Latvia"], ["LT", "Lithuania"], ["LU", "Luxembourg"],
  ["MY", "Malaysia"], ["MT", "Malta"], ["MX", "Mexico"], ["MA", "Morocco"], ["NL", "Netherlands"],
  ["NZ", "New Zealand"], ["NI", "Nicaragua"], ["NG", "Nigeria"], ["NO", "Norway"], ["PK", "Pakistan"],
  ["PA", "Panama"], ["PY", "Paraguay"], ["PE", "Peru"], ["PH", "Philippines"], ["PL", "Poland"],
  ["PT", "Portugal"], ["QA", "Qatar"], ["RO", "Romania"], ["SA", "Saudi Arabia"], ["RS", "Serbia"],
  ["SG", "Singapore"], ["SK", "Slovakia"], ["SI", "Slovenia"], ["ZA", "South Africa"], ["KR", "South Korea"],
  ["ES", "Spain"], ["SE", "Sweden"], ["CH", "Switzerland"], ["TW", "Taiwan"], ["TH", "Thailand"],
  ["TR", "Türkiye"], ["UA", "Ukraine"], ["AE", "United Arab Emirates"], ["GB", "United Kingdom"],
  ["US", "United States"], ["UY", "Uruguay"], ["VE", "Venezuela"], ["VN", "Vietnam"],
] as const satisfies ReadonlyArray<readonly [string, string]>;

export function listCountryName(code: string): string | null {
  return LIST_COUNTRIES.find(([known]) => known === code)?.[1] ?? null;
}

/** An own site to watch on: a web link, where `{title}` is replaced by the title. */
const ownSiteSchema = z.union([
  z.literal(""),
  z
    .string()
    .trim()
    .max(2048)
    .refine((value) => {
      try {
        const { protocol } = new URL(value.replaceAll("{title}", "title"));
        return protocol === "https:" || protocol === "http:";
      } catch {
        return false;
      }
    }, "Enter a web address that starts with http or https."),
]);

/** Lists settings, sealed with the other app preferences: the country streaming is checked in, own sites for what none of the services carry, and whether Done and On hold are hidden. */
export const listsPreferencesSchema = z.strictObject({
  country: z.union([z.literal(""), z.string().refine((code) => listCountryName(code) !== null)]),
  animeSite: ownSiteSchema,
  watchSite: ownSiteSchema,
  hideDone: z.boolean().optional(),
  hideHold: z.boolean().optional(),
});

export type ListsPreferences = z.infer<typeof listsPreferencesSchema>;

/** The stages the board can hide. */
export type ListHideableStage = "done" | "hold";

export function listStageHidden(preferences: ListsPreferences, stage: ListStage): boolean {
  if (stage === "done") return preferences.hideDone === true;
  return stage === "hold" && preferences.hideHold === true;
}

/** The stages the board shows, in order. */
export function listShownStages(preferences: ListsPreferences): ListStage[] {
  return LIST_STAGES.filter((stage) => !listStageHidden(preferences, stage));
}

/** The settings change that hides or shows Done or On hold. */
export function listStageVisibility(stage: ListHideableStage, hidden: boolean): Partial<ListsPreferences> {
  return stage === "done" ? { hideDone: hidden } : { hideHold: hidden };
}

export const DEFAULT_LISTS_PREFERENCES: ListsPreferences = { country: "", animeSite: "", watchSite: "" };

/** The own site for this idea's category, or null when none is set. */
export function listOwnSite(content: ListItemContent, preferences: ListsPreferences): string | null {
  return (content.anime ? preferences.animeSite : preferences.watchSite) || null;
}

function lookupTitle(content: ListItemContent): string {
  return content.source?.englishTitle ?? content.title;
}

export function listOwnSiteUrl(site: string, content: ListItemContent): string {
  return site.replaceAll("{title}", encodeURIComponent(lookupTitle(content)));
}

export function listStreamingServiceUrl(service: ListStreamingService, content: ListItemContent): string {
  return `${LIST_STREAMING_SERVICE_SEARCH[service]}${encodeURIComponent(lookupTitle(content))}`;
}

/** Where a watch idea's main button opens: the first service that has it, else the user's own site once none does; null until then. */
export function listWatchTarget(
  content: ListItemContent,
  services: readonly ListStreamingService[] | undefined,
  site: string | null,
): { label: string; url: string } | null {
  const service = services?.[0];
  if (service) return { label: LIST_STREAMING_SERVICE_LABELS[service], url: listStreamingServiceUrl(service, content) };
  return services && site ? { label: "Watch", url: listOwnSiteUrl(site, content) } : null;
}

/** What the API is asked for a watch idea; null for other kinds or before a country is set. */
export function listWhereToWatchRequest(
  content: ListItemContent,
  preferences: ListsPreferences,
): ListWhereToWatchRequest | null {
  if (content.kind !== "watch" || !preferences.country) return null;
  return {
    title: lookupTitle(content),
    country: preferences.country,
    ...(content.source?.imdbId ? { imdbId: content.source.imdbId } : {}),
    ...(content.source?.year != null ? { year: content.source.year } : {}),
  };
}

/** Keyed by the idea's opaque id, never its title. */
export function listWhereToWatchQueryKey(ideaId: string, request: ListWhereToWatchRequest | null) {
  return [...LIST_WHERE_TO_WATCH_QUERY_KEY, ideaId, request?.country ?? "", request?.imdbId ?? ""] as const;
}
