import type { PluginSettings } from "@getpaseo/plugin/server";
import type { AuthStatus, Overview, PullRequest } from "../shared/rpc";
import { DEFAULT_READY_PATTERN, isValidPattern, preferences } from "../shared/settings";
import { cacheKey, SharedCache } from "./cache";
import { describe, mySection, normalizeLogin, type ReviewRules, reviewSection } from "./classify";
import { fetchViewer, searchPullRequests } from "./github";
import {
  acrossTokens,
  joinedLogin,
  requireTokens,
  resolveTokens,
  scopedQuery,
  type TokenScope,
  uniqueById,
} from "./token";

type Preferences = PluginSettings<typeof preferences.schema>;
type Values = ReturnType<typeof preferences.schema.parse>;

const cache = new SharedCache<Omit<Overview, "stale">>("cache-overview.json");

const MINE_QUERY = "is:pr is:open archived:false author:@me";
const REVIEW_QUERY = "is:pr is:open draft:false archived:false";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function byUpdated(a: PullRequest, b: PullRequest): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

function byReadyAt(a: PullRequest, b: PullRequest): number {
  return (a.readyAt ?? "").localeCompare(b.readyAt ?? "");
}

export async function authStatus(): Promise<AuthStatus> {
  const resolved = await resolveTokens();
  const tokens = await Promise.all(
    resolved.map(async ({ id, owner, token }) => {
      try {
        const { login, warnings } = await fetchViewer(token);
        return { id, owner, login, error: warnings.length ? warnings.join(" ") : null };
      } catch (error) {
        return { id, owner, login: null, error: String((error as Error).message ?? error) };
      }
    }),
  );
  return { source: resolved[0]?.source ?? "none", tokens };
}

export async function loadOverview(settings: Preferences, allowStale: boolean): Promise<Overview> {
  const tokens = await requireTokens();
  const stored = await settings.read();
  const prefs = stored.status === "ready" ? stored.values : preferences.schema.parse({});
  const { value, stale } = await cache.get(
    cacheKey(tokens.map(({ owner, token }) => [owner, token]), prefs),
    async () => {
      const { results, warnings } = await acrossTokens(tokens, (scope) => fetchOverview(scope, prefs));
      return {
        login: joinedLogin(results),
        mine: sortSections(uniqueById(results.flatMap((result) => result.mine))),
        reviews: sortSections(uniqueById(results.flatMap((result) => result.reviews))),
        warnings,
        fetchedAt: new Date().toISOString(),
      };
    },
    allowStale,
  );
  return { ...value, stale };
}

function sortSections(prs: PullRequest[]): PullRequest[] {
  return prs.sort((a, b) => {
    if (a.section !== b.section) return a.section.localeCompare(b.section);
    return a.section === "ready" || a.section === "review" ? byReadyAt(a, b) : byUpdated(a, b);
  });
}

export function reviewRules(prefs: Values, login: string): ReviewRules {
  return {
    viewer: login,
    readyPattern: new RegExp(isValidPattern(prefs.readyPattern) ? prefs.readyPattern : DEFAULT_READY_PATTERN, "i"),
    botLogins: new Set(prefs.reviewBotLogins.map(normalizeLogin).filter(Boolean)),
    botActivityResetsReady: prefs.botActivityResetsReady,
  };
}

async function fetchOverview(scope: TokenScope, prefs: Values): Promise<Omit<Overview, "stale">> {
  const reviewQueries = [...new Set(prefs.reviewQueries.map((query) => query.trim()).filter(Boolean))];
  const reviewFilters = [
    prefs.hideDependabot ? "-author:app/dependabot" : null,
    prefs.reviewActivityWeeks > 0
      ? `updated:>=${new Date(Date.now() - prefs.reviewActivityWeeks * WEEK_MS).toISOString().slice(0, 10)}`
      : null,
  ].filter(Boolean);
  const { login, results, warnings } = await searchPullRequests(
    scope.token,
    [MINE_QUERY, ...reviewQueries.map((query) => [REVIEW_QUERY, ...reviewFilters, query].join(" "))].map(
      (query) => scopedQuery(query, scope),
    ),
  );

  const rules = reviewRules(prefs, login);

  const [authored = [], ...requested] = results;
  const mine = authored.map((raw) => {
    const pr = describe(raw, rules);
    return { ...pr, section: mySection(pr) };
  });

  const seen = new Set<string>();
  const reviews: PullRequest[] = [];
  for (const raw of requested.flat()) {
    if (seen.has(raw.id) || normalizeLogin(raw.author?.login ?? "") === normalizeLogin(login)) continue;
    seen.add(raw.id);
    const pr = describe(raw, rules);
    reviews.push({ ...pr, section: reviewSection(pr, prefs.skipOthersReviewing) });
  }

  return {
    login,
    mine,
    reviews,
    warnings,
    fetchedAt: new Date().toISOString(),
  };
}
