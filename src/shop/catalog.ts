import type { Fetcher } from "../score/fetcher.ts";
import { isOk, isRecord, parseJson } from "../score/util.ts";

export const USDC_DECIMALS = 6; // USDC's ERC-20 interface on Arc; x402 amounts are in these units

export interface Variant {
  id: string;
  productId: string;
  handle: string;
  title: string; // "Boxy Tee / M"
  price: bigint; // USDC atomic units
  available: boolean;
}

export interface Product {
  id: string;
  handle: string;
  title: string;
  description: string;
  variants: Variant[];
}

export interface Catalog {
  origin: string; // the shop it was read from
  shopName: string;
  products: Product[];
  skipped: string[]; // variants left out because their data could not be trusted
  syncedAt: string;
}

/** "18.00" -> 18000000n. Exact: no floats near money. */
export function toAtomic(price: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(price.trim());
  if (!m) throw new Error(`not a price: "${price}"`);
  return BigInt(m[1]!) * 10n ** BigInt(USDC_DECIMALS) + BigInt((m[2] ?? "").padEnd(USDC_DECIMALS, "0"));
}

/** 18000000n -> "18.00" */
export function fromAtomic(amount: bigint): string {
  const s = amount.toString().padStart(USDC_DECIMALS + 1, "0");
  const frac = s.slice(-USDC_DECIMALS).replace(/0+$/, "").padEnd(2, "0");
  return `${s.slice(0, -USDC_DECIMALS)}.${frac}`;
}

const text = (html: unknown) => String(html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

/**
 * Read the shop's own public catalog (Shopify's /products.json and /meta.json).
 * Prices come only from here, never from a buyer.
 */
export async function loadCatalog(origin: string, fetcher: Fetcher): Promise<Catalog> {
  const metaRes = await fetcher(`${origin}/meta.json`);
  const meta = isOk(metaRes) ? parseJson(metaRes.body) : undefined;
  if (!isRecord(meta)) throw new Error(`${origin}/meta.json: HTTP ${metaRes.status}${metaRes.error ? ` (${metaRes.error})` : ""}`);
  // shortcut: 1 USD = 1 USDC and no FX, so only USD shops; add a rate source before taking other currencies
  if (meta.currency !== "USD") throw new Error(`shop currency is ${String(meta.currency)}; only USD shops can be priced in USDC`);

  // shortcut: first page only (250 products), enough for a demo store; follow ?page= for a full catalog
  const res = await fetcher(`${origin}/products.json?limit=250`);
  const data = isOk(res) ? parseJson(res.body) : undefined;
  if (!isRecord(data) || !Array.isArray(data.products)) throw new Error(`${origin}/products.json: HTTP ${res.status}${res.error ? ` (${res.error})` : ""}`);
  const skipped: string[] = [];
  const products = data.products.filter(isRecord).flatMap((p): Product[] => {
    // One broken product must not take the shop down: leave it out, say so, keep selling the rest.
    if (!/^[\w-]+$/.test(String(p.handle))) return (skipped.push(`product ${String(p.id)}: unusable handle`), []);
    const variants = (Array.isArray(p.variants) ? p.variants : []).filter(isRecord).flatMap((v): Variant[] => {
      let price: bigint;
      try {
        price = toAtomic(String(v.price));
      } catch {
        return (skipped.push(`variant ${String(v.id)} of ${String(p.handle)}: price "${String(v.price)}"`), []);
      }
      if (price <= 0n) return (skipped.push(`variant ${String(v.id)} of ${String(p.handle)}: price is zero`), []);
      const title = v.title && v.title !== "Default" && v.title !== "Default Title" ? `${String(p.title)} / ${String(v.title)}` : String(p.title);
      return [{ id: String(v.id), productId: String(p.id), handle: String(p.handle), title, price, available: v.available === true }];
    });
    return variants.length ? [{ id: String(p.id), handle: String(p.handle), title: String(p.title), description: text(p.body_html), variants }] : [];
  });
  return { origin, shopName: typeof meta.name === "string" ? meta.name : new URL(origin).host, products, skipped, syncedAt: new Date().toISOString() };
}

export function findVariant(catalog: Catalog, variantId: string): Variant | undefined {
  for (const p of catalog.products) for (const v of p.variants) if (v.id === variantId) return v;
  return undefined;
}
