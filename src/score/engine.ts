import type { Check, Group, Report, ScoredCheck, ShopContext, Status } from "./types.ts";
import { memoize, type Fetcher } from "./fetcher.ts";
import { isOk, parseJson, isRecord } from "./util.ts";
import { aiCrawlers, llmsTxt, structuredData, sitemap } from "./checks/find.ts";
import { catalog, readablePages } from "./checks/understand.ts";
import { ucp, mcp, x402 } from "./checks/buy.ts";
import { a2aCard, erc8004, listings } from "./checks/trust.ts";

export const CHECKS: Check[] = [aiCrawlers, llmsTxt, structuredData, sitemap, catalog, readablePages, ucp, mcp, x402, a2aCard, erc8004, listings];

// Group weights from docs/PLAN.md, split evenly over the checks a group has.
// Tune here once ~20 real shops are scored.
export const GROUP_WEIGHTS: Record<Group, number> = { find: 25, understand: 20, buy: 35, trust: 20 };
const STATUS_FACTOR: Record<Status, number> = { pass: 1, partial: 0.5, fail: 0 };

export function normaliseOrigin(input: string): string {
  // a bare localhost is the local demo storefront, which has no TLS
  const scheme = /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(input) ? "http" : "https";
  const withScheme = /^https?:\/\//i.test(input) ? input : `${scheme}://${input}`;
  const u = new URL(withScheme);
  return `${u.protocol}//${u.host}`;
}

/** At most n requests in flight per run: a burst of 15 parallel GETs gets a scorer rate-limited (HTTP 429). */
function limit(n: number, fetcher: Fetcher): Fetcher {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (url, postJson) => {
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      return await fetcher(url, postJson);
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export function createContext(origin: string, fetcher: Fetcher): ShopContext {
  const get = memoize(limit(3, fetcher));
  const abs = (p: string) => (p.startsWith("http") ? p : origin + p);
  let sample: Promise<string | null> | undefined;
  return {
    origin,
    get: (p) => get(abs(p)),
    post: (url, json) => get(url, json),
    sampleProductUrl() {
      sample ??= (async () => {
        const cat = await get(abs("/products.json"));
        const data = isOk(cat) ? parseJson(cat.body) : undefined;
        if (isRecord(data) && Array.isArray(data.products)) {
          const first = data.products.find((p) => isRecord(p) && typeof p.handle === "string");
          if (isRecord(first)) return `${origin}/products/${first.handle as string}`;
        }
        const sm = await get(abs("/sitemap.xml"));
        if (isOk(sm)) {
          const loc = [...sm.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!).find((l) => /\/products\/[^/]+$/.test(l));
          if (loc) return loc;
        }
        return null;
      })();
      return sample;
    },
  };
}

export function grade(score: number): Report["grade"] {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

export async function scoreShop(input: string, fetcher: Fetcher, opts: { mock?: boolean; checks?: Check[] } = {}): Promise<Report> {
  const checks = opts.checks ?? CHECKS;
  const origin = normaliseOrigin(input);
  const ctx = createContext(origin, fetcher);
  const perGroup = (g: Group) => checks.filter((c) => c.group === g).length;

  const scored: ScoredCheck[] = await Promise.all(
    checks.map(async (c) => {
      const max = GROUP_WEIGHTS[c.group] / perGroup(c.group);
      const r = await c.run(ctx);
      return { id: c.id, group: c.group, title: c.title, ...r, points: round(max * STATUS_FACTOR[r.status]), max: round(max) };
    }),
  );

  const groups = {} as Report["groups"];
  for (const g of Object.keys(GROUP_WEIGHTS) as Group[]) {
    const inGroup = scored.filter((c) => c.group === g);
    const max = inGroup.length ? GROUP_WEIGHTS[g] : 0;
    groups[g] = { points: Math.min(max, round(sum(inGroup.map((c) => c.points)))), max };
  }
  const total = sum(Object.values(groups).map((g) => g.points));
  const max = sum(Object.values(groups).map((g) => g.max));
  const score = Math.round((total / max) * 100);
  return { origin, scoredAt: new Date().toISOString(), mock: opts.mock ?? false, score, grade: grade(score), groups, checks: scored };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round = (n: number) => Math.round(n * 100) / 100;
