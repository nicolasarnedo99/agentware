import type { Check, CheckResult } from "../types.ts";
import { ev, isOk, parseJson, isRecord, botWall } from "../util.ts";

export const catalog: Check = {
  id: "catalog",
  group: "understand",
  title: "Machine-readable catalog",
  async run(ctx): Promise<CheckResult> {
    const res = await ctx.get("/products.json");
    const fix = "Expose a JSON catalog (Shopify's /products.json, or a feed linked from llms.txt) with prices and stock per variant.";
    const data = isOk(res) ? parseJson(res.body) : undefined;
    const products = isRecord(data) && Array.isArray(data.products) ? data.products.filter(isRecord) : null;
    if (!products || products.length === 0) {
      const found = !isOk(res) ? `HTTP ${res.status}` : products ? "empty products array" : "not a JSON catalog";
      return { status: "fail", detail: "no machine-readable catalog at /products.json", evidence: [ev(res, found)], fix };
    }
    const variants = products.flatMap((p) => (Array.isArray(p.variants) ? p.variants.filter(isRecord) : []));
    const priced = variants.filter((v) => v.price !== undefined && v.price !== null && v.price !== "").length;
    const stocked = variants.filter((v) => typeof v.available === "boolean").length;
    const found = `${products.length} products, ${variants.length} variants; price on ${priced}, availability on ${stocked}`;
    if (variants.length > 0 && priced === variants.length && stocked === variants.length) {
      return { status: "pass", detail: "prices and stock readable without rendering", evidence: [ev(res, found)] };
    }
    return {
      status: "partial",
      detail: "catalog readable but prices or stock missing on some variants",
      evidence: [ev(res, found)],
      fix: "Include price and availability on every variant of the catalog.",
    };
  },
};

export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MIN_TEXT = 300;
const MAX_HTML = 2 * 1024 * 1024;

export const readablePages: Check = {
  id: "readable-pages",
  group: "understand",
  title: "Pages an agent can read",
  async run(ctx): Promise<CheckResult> {
    const url = (await ctx.sampleProductUrl()) ?? `${ctx.origin}/`;
    const res = await ctx.get(url);
    const wall = botWall(res);
    if (wall) {
      return { status: "fail", detail: wall, evidence: [ev(res, wall)], fix: "Let well-behaved agents through on a plain GET: allowlist verified AI bots in the WAF or bot-protection rules." };
    }
    if (!isOk(res)) {
      return { status: "fail", detail: `page answered HTTP ${res.status}`, evidence: [ev(res, `HTTP ${res.status}`)], fix: "Serve product pages with HTTP 200 to a plain GET." };
    }
    const text = visibleText(res.body);
    const kb = Math.round(res.body.length / 1024);
    const found = `${kb} KB HTML, ${text.length} chars of text without JavaScript`;
    if (text.length < MIN_TEXT) {
      return { status: "fail", detail: "page is empty without JavaScript", evidence: [ev(res, found)], fix: "Server-render product name, price and description so they appear without JavaScript." };
    }
    if (res.body.length > MAX_HTML) {
      return { status: "partial", detail: `page is heavy (${kb} KB) for an agent's context`, evidence: [ev(res, found)], fix: "Trim inline scripts and markup on product pages, or offer a lighter text/markdown version." };
    }
    return { status: "pass", detail: "product page readable on a plain GET", evidence: [ev(res, found)] };
  },
};
