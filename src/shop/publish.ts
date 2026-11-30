import { esc, page } from "../web/pages.ts";
import { fromAtomic, type Product } from "./catalog.ts";
import type { Shop } from "./shop.ts";
import { ARC_TESTNET } from "./x402.ts";

// Everything the storefront publishes for agents, generated from the synced catalog.

const usdc = (n: bigint) => fromAtomic(n);
const products = (shop: Shop) => shop.catalog?.products ?? [];
const buyUrl = (shop: Shop, variantId: string) => `${shop.cfg.publicOrigin}/buy/${variantId}`;

export function robotsTxt(shop: Shop): string {
  return `User-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${shop.cfg.publicOrigin}/sitemap.xml\n`;
}

export function llmsTxt(shop: Shop): string {
  const o = shop.cfg.publicOrigin;
  return [
    `# ${shop.catalog?.shopName ?? "Shop"}`,
    "",
    `> The agent storefront of ${shop.state.record.origin}. Agents can read the catalog, pay in USDC over x402 on Arc testnet (${ARC_TESTNET}), track orders and ask for refunds.`,
    "",
    "## Catalog",
    `- [All products (JSON, USDC prices, buy URLs)](${o}/catalog)`,
    ...products(shop).map((p) => `- [${p.title}](${o}/products/${p.handle})`),
    "",
    "## Buy",
    `- [x402 manifest](${o}/.well-known/x402): GET /buy/{variantId} or POST /orders answers HTTP 402 with the exact total; retry with a PAYMENT-SIGNATURE header.`,
    `- [OpenAPI](${o}/openapi.json)`,
    `- MCP server (Streamable HTTP): ${o}/mcp with search_products, get_product, quote, place_order, order_status, request_refund.`,
    "",
    "## Trust",
    `- [A2A agent card](${o}/.well-known/agent-card.json)`,
    `- [ERC-8004 registration](${o}/.well-known/agent-registration.json)`,
    `- [Live status](${o}/status)`,
    "",
  ].join("\n");
}

export function sitemapXml(shop: Shop): string {
  const urls = products(shop).map((p) => `  <url><loc>${shop.cfg.publicOrigin}/products/${esc(p.handle)}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Shopify-shaped, so any agent that already reads /products.json reads this one. */
export function productsJson(shop: Shop) {
  return { products: products(shop).map((p) => ({ id: p.id, title: p.title, handle: p.handle, body_html: p.description, variants: p.variants.map((v) => ({ id: v.id, title: v.title, price: usdc(v.price), available: v.available })) })) };
}

export function catalogJson(shop: Shop) {
  return {
    shop: shop.catalog?.shopName,
    source: shop.state.record.origin,
    currency: "USDC",
    network: ARC_TESTNET,
    syncedAt: shop.catalog?.syncedAt,
    products: products(shop).map((p) => ({
      id: p.id, handle: p.handle, title: p.title, description: p.description, url: `${shop.cfg.publicOrigin}/products/${p.handle}`,
      variants: p.variants.map((v) => ({ id: v.id, title: v.title, priceUsdc: usdc(v.price), available: v.available, buy: v.available ? buyUrl(shop, v.id) : null })),
    })),
  };
}

export function productPage(shop: Shop, p: Product): string {
  const jsonLd = {
    "@context": "https://schema.org", "@type": "Product", name: p.title, description: p.description, url: `${shop.cfg.publicOrigin}/products/${p.handle}`,
    offers: p.variants.map((v) => ({ "@type": "Offer", name: v.title, price: usdc(v.price), priceCurrency: "USD", availability: `https://schema.org/${v.available ? "InStock" : "OutOfStock"}`, url: buyUrl(shop, v.id) })),
  };
  const rows = p.variants.map((v) => `<tr><td>${esc(v.title)}</td><td class="n">${usdc(v.price)} USDC</td><td>${v.available ? `<code>GET ${esc(buyUrl(shop, v.id))}</code>` : "sold out"}</td></tr>`).join("");
  return page(
    `${p.title} · ${shop.catalog!.shopName}`,
    `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
<p class="small"><a href="/">${esc(shop.catalog!.shopName)}</a></p><h1>${esc(p.title)}</h1><p>${esc(p.description)}</p>
<div class="card scroll"><table><tr><th>Variant</th><th class="n">Price</th><th>Buy</th></tr>${rows}</table></div>
<h2>How an agent buys this</h2>
<p>Send the GET request shown for a variant, or POST <code>/orders</code> with <code>{"items":[{"variantId":"…","quantity":1}]}</code>. The storefront answers HTTP 402 with x402 payment requirements for the exact total in USDC on Arc testnet (${ARC_TESTNET}). Sign the payment and send the same request again with a <code>PAYMENT-SIGNATURE</code> header. The answer is the order, with a refund token. Prices come from the shop's own catalog at ${esc(shop.state.record.origin)}; the order is created in the shop's own system and fulfilled by the shop.</p>`,
  );
}

export function homePage(shop: Shop): string {
  const rows = products(shop).map((p) => `<tr><td><a href="/products/${esc(p.handle)}">${esc(p.title)}</a></td><td class="n">${usdc(p.variants[0]?.price ?? 0n)} USDC</td><td>${p.variants.some((v) => v.available) ? "in stock" : "sold out"}</td></tr>`).join("");
  return page(
    `${shop.catalog?.shopName ?? "Shop"} · agent storefront`,
    `<h1>${esc(shop.catalog?.shopName ?? "Shop")}</h1><p class="muted">The agent storefront of <a href="${esc(shop.state.record.origin)}">${esc(shop.state.record.origin)}</a>: the same catalog, payable in USDC over x402 on Arc testnet, with orders and refunds handled without a person. Ownership of the shop was proven (${esc(shop.state.record.verified?.method)}) before anything here was published.</p>
<div class="card scroll"><table><tr><th>Product</th><th class="n">From</th><th>Stock</th></tr>${rows}</table></div>
<p class="small">For agents: <a href="/llms.txt">llms.txt</a> · <a href="/catalog">catalog</a> · <a href="/.well-known/x402">x402</a> · <a href="/openapi.json">OpenAPI</a> · <code>/mcp</code> · <a href="/.well-known/agent-card.json">A2A card</a> · <a href="/.well-known/agent-registration.json">ERC-8004</a> · <a href="/status">status</a></p>`,
  );
}

/** Discovery manifest per the open proposal (x402-foundation/x402 PR #2979); the live 402 is the source of truth. */
export function x402Manifest(shop: Shop) {
  const o = shop.cfg.publicOrigin;
  return {
    x402Version: 2, kind: "resource-server", name: shop.catalog?.shopName, description: `Buy from ${shop.state.record.origin} in USDC on Arc testnet`,
    resources: [
      ...products(shop).flatMap((p) => p.variants.filter((v) => v.available).map((v) => ({ url: buyUrl(shop, v.id), method: "GET", description: `Buy one ${v.title} for ${usdc(v.price)} USDC` }))),
      { url: `${o}/orders`, method: "POST", description: "Buy a cart: { items: [{ variantId, quantity }] }" },
    ],
  };
}

export function agentCard(shop: Shop) {
  const name = shop.catalog?.shopName ?? "Shop";
  return {
    name: `${name} shop agent`, description: `Sells ${name}'s catalog to agents: search, quotes, orders paid in USDC over x402 on Arc testnet, order status and refunds by policy.`,
    version: "1.0.0", supportedInterfaces: [{ url: `${shop.cfg.publicOrigin}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: { streaming: false, pushNotifications: false }, defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      { id: "catalog", name: "Catalog search", description: "Find products, prices in USDC and stock.", tags: ["commerce", "catalog"] },
      { id: "order", name: "Order over x402", description: "Quote a cart and pay for it in USDC on Arc testnet.", tags: ["commerce", "x402", "usdc"] },
      { id: "refund", name: "Refunds", description: "Ask for a refund; decided by the shop's policy and paid back to the payer.", tags: ["commerce", "refund"] },
    ],
  };
}

/** ERC-8004 registration file. `registrations` stays empty until the agent is registered on Arc testnet. */
export function agentRegistration(shop: Shop, registry: string) {
  const o = shop.cfg.publicOrigin;
  const name = shop.catalog?.shopName ?? "Shop";
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: `${name} shop agent`, description: `Agent storefront of ${shop.state.record.origin}.`, image: "",
    services: [{ name: "MCP", endpoint: `${o}/mcp`, version: "2025-06-18" }, { name: "A2A", endpoint: `${o}/.well-known/agent-card.json`, version: "1.0" }, { name: "web", endpoint: `${o}/` }],
    x402Support: true, active: !shop.state.killed(),
    registrations: shop.cfg.agentId ? [{ agentId: Number(shop.cfg.agentId), agentRegistry: `${ARC_TESTNET}:${registry}` }] : [],
    supportedTrust: [],
  };
}

export function openApi(shop: Shop) {
  const items = { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["variantId"], properties: { variantId: { type: "string" }, quantity: { type: "integer", minimum: 1, maximum: 20 } } } } } };
  const paid = { "200": { description: "Order created" }, "402": { description: "x402 v2 payment requirements in the PAYMENT-REQUIRED header and the body" }, "503": { description: "Kill switch on, or catalog stale" } };
  return {
    openapi: "3.0.3", info: { title: `${shop.catalog?.shopName ?? "Shop"} agent storefront`, version: "1.0.0", description: "Catalog, x402 orders in USDC on Arc testnet, order status and refunds." },
    servers: [{ url: shop.cfg.publicOrigin }],
    paths: {
      "/catalog": { get: { summary: "Catalog with USDC prices and buy URLs", responses: { "200": { description: "Catalog" } } } },
      "/buy/{variantId}": { get: { summary: "Buy one unit (x402)", parameters: [{ name: "variantId", in: "path", required: true, schema: { type: "string" } }], responses: paid } },
      "/orders": { post: { summary: "Buy a cart (x402)", requestBody: { required: true, content: { "application/json": { schema: items } } }, responses: paid } },
      "/orders/{id}": { get: { summary: "Order status", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Order" }, "404": { description: "Unknown order" } } } },
      "/refunds": { post: { summary: "Ask for a refund", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["orderId", "refundToken", "reason"], properties: { orderId: { type: "string" }, refundToken: { type: "string" }, reason: { type: "string" } } } } } }, responses: { "200": { description: "refunded, or escalated to the owner" } } } },
    },
  };
}
