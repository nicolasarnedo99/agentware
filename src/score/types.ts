import type { Fetcher, FetchResult } from "./fetcher.ts";

export type Group = "find" | "understand" | "buy" | "trust";
export type Status = "pass" | "partial" | "fail";

export interface Evidence {
  url: string;
  status: number; // HTTP status, 0 = network error
  found: string; // one line: what was found there
}

export interface CheckResult {
  status: Status;
  evidence: Evidence[];
  detail: string; // one line summary of the outcome
  fix?: string; // one line fix, set unless status is pass
}

export interface Check {
  id: string;
  group: Group;
  title: string;
  run(ctx: ShopContext): Promise<CheckResult>;
}

/** What every check gets: the shop origin and a memoised fetcher. */
export interface ShopContext {
  origin: string; // e.g. https://example.com
  get(path: string): Promise<FetchResult>;
  /** POST JSON to an absolute URL. Read-only JSON-RPC only (MCP tools/list, eth_call). */
  post(url: string, json: unknown): Promise<FetchResult>;
  /** A product page URL, from products.json, else the sitemap. Null if none found. */
  sampleProductUrl(): Promise<string | null>;
}

export interface ScoredCheck extends CheckResult {
  id: string;
  group: Group;
  title: string;
  points: number;
  max: number;
}

export interface Report {
  origin: string;
  scoredAt: string;
  mock: boolean;
  score: number; // 0-100
  grade: "A" | "B" | "C" | "D" | "F";
  groups: Record<Group, { points: number; max: number }>;
  checks: ScoredCheck[];
}

export type { Fetcher, FetchResult };
