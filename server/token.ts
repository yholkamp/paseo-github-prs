import { execCommand } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { AuthStatus } from "../shared/rpc";
import { GitHubError } from "./github";
import { configDir, readConfigFile, writeConfigFile } from "./storage";

type Source = AuthStatus["source"];

export interface ResolvedToken {
  id: string;
  owner: string | null;
  token: string;
  source: Exclude<Source, "none">;
}

interface SavedToken {
  id: string;
  owner: string | null;
  token: string;
}

export interface TokenScope {
  token: string;
  label: string;
  qualifier: string;
}

const TOKENS_FILE = "tokens.json";
const LEGACY_TOKEN_FILE = "token";

let cached: Promise<ResolvedToken[]> | null = null;

export function resolveTokens(): Promise<ResolvedToken[]> {
  cached ??= lookupTokens();
  return cached;
}

export async function requireTokens(): Promise<ResolvedToken[]> {
  const tokens = await resolveTokens();
  if (tokens.length === 0) {
    throw new Error("No GitHub token configured. Add one under Settings → Plugins → GitHub PRs.");
  }
  return tokens;
}

export async function tokenForRepo(repo: string): Promise<string> {
  const tokens = await requireTokens();
  const owner = repo.slice(0, repo.indexOf("/"));
  const match = tokens.find((entry) => sameOwner(entry.owner, owner)) ?? tokens.find((entry) => !entry.owner);
  if (!match) throw new Error(`None of the saved GitHub tokens is for ${owner}. Add one under Settings → Plugins → GitHub PRs.`);
  return match.token;
}

export function normalizeOwner(owner: string | null | undefined): string | null {
  const trimmed = owner
    ?.trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/.*$/, "");
  return trimmed ? trimmed : null;
}

function sameOwner(a: string | null, b: string | null): boolean {
  return (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
}

async function readSaved(): Promise<SavedToken[]> {
  const text = await readConfigFile(TOKENS_FILE);
  if (text) {
    try {
      const parsed = JSON.parse(text) as SavedToken[];
      if (Array.isArray(parsed)) return parsed.filter((entry) => typeof entry?.token === "string" && entry.token);
    } catch {
      return [];
    }
  }
  const legacy = (await readConfigFile(LEGACY_TOKEN_FILE))?.trim();
  return legacy ? [{ id: randomUUID(), owner: null, token: legacy }] : [];
}

async function writeSaved(tokens: SavedToken[]): Promise<void> {
  await writeConfigFile(TOKENS_FILE, JSON.stringify(tokens, null, 2) + "\n");
  await rm(join(configDir, LEGACY_TOKEN_FILE), { force: true });
  cached = null;
}

export async function storeToken(token: string, owner: string | null): Promise<void> {
  const saved = await readSaved();
  const existing = saved.find((entry) => sameOwner(entry.owner, owner));
  if (existing) existing.token = token.trim();
  else saved.push({ id: randomUUID(), owner, token: token.trim() });
  await writeSaved(saved);
}

export async function removeStoredToken(id: string): Promise<void> {
  await writeSaved((await readSaved()).filter((entry) => entry.id !== id));
}

async function lookupTokens(): Promise<ResolvedToken[]> {
  const saved = await readSaved();
  if (saved.length > 0) return saved.map((entry) => ({ ...entry, source: "saved" }));

  const env = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  if (env) return [{ id: "env", owner: null, token: env, source: "env" }];

  try {
    const { stdout } = await execCommand("gh", ["auth", "token"], { timeout: 5000 });
    const token = stdout.trim();
    if (token) return [{ id: "gh", owner: null, token, source: "gh" }];
  } catch {
    // gh is missing or not logged in
  }
  return [];
}

export function tokenLabel(owner: string | null): string {
  return owner ? `${owner} token` : "Token for other owners";
}

function scopes(tokens: ResolvedToken[]): TokenScope[] {
  const owners = tokens.flatMap((entry) => (entry.owner ? [entry.owner] : []));
  return tokens.map((entry) => ({
    token: entry.token,
    label: tokenLabel(entry.owner),
    qualifier: entry.owner ? `user:${entry.owner}` : owners.map((owner) => `-user:${owner}`).join(" "),
  }));
}

export function scopedQuery(query: string, scope: TokenScope): string {
  return scope.qualifier ? `${query} ${scope.qualifier}` : query;
}

export async function acrossTokens<T extends { warnings: string[] }>(
  tokens: ResolvedToken[],
  load: (scope: TokenScope) => Promise<T>,
): Promise<{ results: T[]; warnings: string[] }> {
  const all = scopes(tokens);
  const settled = await Promise.allSettled(all.map(load));
  const prefix = (label: string, message: string) => (all.length > 1 ? `${label}: ${message}` : message);
  const results: T[] = [];
  const warnings: string[] = [];
  settled.forEach((outcome, index) => {
    const label = all[index]!.label;
    if (outcome.status === "fulfilled") {
      results.push(outcome.value);
      warnings.push(...outcome.value.warnings.map((warning) => prefix(label, warning)));
    } else {
      const reason = outcome.reason as Error;
      warnings.push(prefix(label, reason?.message ?? String(reason)));
    }
  });
  if (results.length === 0) {
    const first = settled[0] as PromiseRejectedResult;
    if (all.length === 1) throw first.reason;
    throw new GitHubError(warnings.join("\n"), (first.reason as GitHubError)?.status ?? null);
  }
  return { results, warnings: [...new Set(warnings)] };
}

export function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => !seen.has(item.id) && !!seen.add(item.id));
}

export function joinedLogin(results: Array<{ login: string }>): string {
  return [...new Set(results.map((result) => result.login))].join(", @");
}
