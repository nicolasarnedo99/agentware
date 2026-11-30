import type { Check, CheckResult } from "../types.ts";
import { ev, isOk, looksLikeHtml, parseJson, isRecord } from "../util.ts";

export const AI_BOTS = ["GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended"];

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; path: string }[];
}

export function parseRobots(txt: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let cur: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === "allow" || key === "disallow") && value !== "") {
        cur.rules.push({ allow: key === "allow", path: value });
      }
    }
  }
  return groups;
}

function ruleMatches(rulePath: string, path: string): boolean {
  const anchored = rulePath.endsWith("$");
  const pattern = rulePath.replace(/\$$/, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp("^" + pattern + (anchored ? "$" : "")).test(path);
}

/** RFC 9309: the most specific matching group, then the longest matching rule; Allow wins ties. */
export function isAllowed(groups: RobotsGroup[], bot: string, path: string): boolean {
  const b = bot.toLowerCase();
  const group = groups.find((g) => g.agents.includes(b)) ?? groups.find((g) => g.agents.includes("*"));
  if (!group) return true;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of group.rules) {
    if (!ruleMatches(r.path, path)) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
  }
  return best ? best.allow : true;
}

export const aiCrawlers: Check = {
  id: "ai-crawlers",
  group: "find",
  title: "AI crawlers allowed",
  async run(ctx): Promise<CheckResult> {
    const res = await ctx.get("/robots.txt");
    if (res.status === 404 || (isOk(res) && looksLikeHtml(res))) {
      return { status: "pass", detail: "no robots.txt, so every crawler is allowed", evidence: [ev(res, "no robots.txt")] };
    }
    if (!isOk(res)) {
      return {
        status: "fail",
        detail: `robots.txt answered HTTP ${res.status}`,
        evidence: [ev(res, `HTTP ${res.status}`)],
        fix: "Serve /robots.txt with HTTP 200 (a 5xx makes crawlers treat the whole site as disallowed).",
      };
    }
    const groups = parseRobots(res.body);
    const product = (await ctx.sampleProductUrl()) ?? `${ctx.origin}/products/`;
    const productPath = new URL(product).pathname;
    const blocked = AI_BOTS.filter((bot) => !isAllowed(groups, bot, "/") || !isAllowed(groups, bot, productPath));
    const found = blocked.length ? `blocked: ${blocked.join(", ")}` : `all of ${AI_BOTS.join(", ")} may crawl / and ${productPath}`;
    const evidence = [ev(res, found)];
    if (blocked.length === 0) return { status: "pass", detail: "all AI crawlers may read the shop", evidence };
    const fix = `Allow ${blocked.join(", ")} in robots.txt for / and /products/.`;
    if (blocked.length === AI_BOTS.length) return { status: "fail", detail: "every AI crawler is blocked", evidence, fix };
    return { status: "partial", detail: `${blocked.length} of ${AI_BOTS.length} AI crawlers blocked`, evidence, fix };
  },
};

// A markdown link to products/collections/a feed, or a path mention like `/collections/all`
// (Shopify's default llms.txt points agents at paths in code spans, not links).
const PRODUCT_LINK = /\]\((?:https?:\/\/[^)\s]*)?\/[^)\s]*(products|collections|catalog|feed)[^)\s]*\)|(^|[\s`(])\/(products|collections)(\/|\.json)/im;

export const llmsTxt: Check = {
  id: "llms-txt",
  group: "find",
  title: "llms.txt",
  async run(ctx): Promise<CheckResult> {
    const res = await ctx.get("/llms.txt");
    const fix = "Publish /llms.txt (llmstxt.org): an H1 with the shop name, a summary, and links to the catalog and key products.";
    if (!isOk(res) || looksLikeHtml(res) || res.body.trim() === "") {
      return { status: "fail", detail: "no llms.txt", evidence: [ev(res, isOk(res) ? "HTML page, not llms.txt" : `HTTP ${res.status}`)], fix };
    }
    const hasH1 = /^#\s+\S/m.test(res.body);
    const hasProducts = PRODUCT_LINK.test(res.body);
    const found = `${res.body.length} bytes, H1 ${hasH1 ? "present" : "missing"}, product/catalog links ${hasProducts ? "present" : "missing"}`;
    if (hasH1 && hasProducts) return { status: "pass", detail: "llms.txt parses and links the catalog", evidence: [ev(res, found)] };
    return {
      status: "partial",
      detail: "llms.txt exists but " + (!hasH1 ? "has no H1 title" : "links no products or catalog"),
      evidence: [ev(res, found)],
      fix: hasH1 ? "Link the catalog (/products.json or a feed) and product pages from llms.txt." : fix,
    };
  },
};

/** Walk any JSON-LD value and collect nodes whose @type includes Product. */
export function findProducts(node: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(node)) node.forEach((n) => findProducts(n, out));
  else if (isRecord(node)) {
    const t = node["@type"];
    const types = Array.isArray(t) ? t : [t];
    if (types.some((x) => typeof x === "string" && /(^|\/)Product(Group)?$/.test(x))) out.push(node);
    for (const v of Object.values(node)) if (typeof v === "object") findProducts(v, out);
  }
  return out;
}

export function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    const parsed = parseJson(m[1]!.trim());
    if (parsed !== undefined) blocks.push(parsed);
  }
  return blocks;
}

function offerFields(product: Record<string, unknown>): { price: boolean; currency: boolean; availability: boolean } {
  const offers: unknown[] = [];
  const collect = (o: unknown) => {
    if (Array.isArray(o)) o.forEach(collect);
    else if (isRecord(o)) {
      offers.push(o);
      if (o.offers) collect(o.offers);
    }
  };
  collect(product.offers);
  // ProductGroup: offers live on hasVariant
  if (Array.isArray(product.hasVariant)) product.hasVariant.forEach((v) => isRecord(v) && collect(v.offers));
  const has = (k: string) => offers.some((o) => isRecord(o) && o[k] !== undefined && o[k] !== "");
  return { price: has("price") || has("lowPrice"), currency: has("priceCurrency"), availability: has("availability") };
}

export const structuredData: Check = {
  id: "structured-data",
  group: "find",
  title: "Product structured data",
  async run(ctx): Promise<CheckResult> {
    const fix = "Add schema.org Product JSON-LD to product pages with offers.price, offers.priceCurrency and offers.availability.";
    const url = await ctx.sampleProductUrl();
    if (!url) return { status: "fail", detail: "no product page found to inspect", evidence: [], fix: "Expose product URLs via /products.json or the sitemap; " + fix };
    const res = await ctx.get(url);
    if (!isOk(res)) return { status: "fail", detail: `product page answered HTTP ${res.status}`, evidence: [ev(res, `HTTP ${res.status}`)], fix };
    const products = jsonLdBlocks(res.body).flatMap((b) => findProducts(b));
    if (products.length === 0) return { status: "fail", detail: "no Product JSON-LD on the product page", evidence: [ev(res, "no schema.org Product in JSON-LD")], fix };
    const f = products.map(offerFields).reduce((a, b) => ({ price: a.price || b.price, currency: a.currency || b.currency, availability: a.availability || b.availability }));
    const missing = Object.entries(f).filter(([, v]) => !v).map(([k]) => k);
    const found = `Product JSON-LD found; ${missing.length ? `missing ${missing.join(", ")}` : "price, currency and availability present"}`;
    if (missing.length === 0) return { status: "pass", detail: "Product JSON-LD with a complete offer", evidence: [ev(res, found)] };
    return { status: "partial", detail: `Product JSON-LD lacks ${missing.join(", ")}`, evidence: [ev(res, found)], fix };
  },
};

export const sitemap: Check = {
  id: "sitemap",
  group: "find",
  title: "Sitemap with products",
  async run(ctx): Promise<CheckResult> {
    const res = await ctx.get("/sitemap.xml");
    const fix = "Serve /sitemap.xml listing product URLs (or a sitemap index with a products sitemap).";
    if (!isOk(res) || !/<(urlset|sitemapindex)[\s>]/i.test(res.body)) {
      return { status: "fail", detail: "no sitemap.xml", evidence: [ev(res, isOk(res) ? "not a sitemap" : `HTTP ${res.status}`)], fix };
    }
    const locs = [...res.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!);
    // product URLs (/products/x) or Shopify-style child sitemaps (sitemap_products_1.xml)
    const productLocs = locs.filter((l) => /[/_]products?[/_.-]/i.test(l));
    const isIndex = /<sitemapindex[\s>]/i.test(res.body);
    const found = `${isIndex ? "sitemap index" : "urlset"} with ${locs.length} entries, ${productLocs.length} product ${isIndex ? "sitemaps" : "URLs"}`;
    if (productLocs.length > 0) return { status: "pass", detail: "sitemap lists products", evidence: [ev(res, found)] };
    return { status: "partial", detail: "sitemap has no product entries", evidence: [ev(res, found)], fix };
  },
};
