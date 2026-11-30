import { createServer, type IncomingMessage, type Server } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { parseJson } from "../score/util.ts";
import { esc, page } from "../web/pages.ts";
import { fromAtomic } from "./catalog.ts";
import { handleA2a, handleMcp } from "./mcp.ts";
import * as pub from "./publish.ts";
import { publicOrder, ShopError, type OrderOutcome, type Shop } from "./shop.ts";
import { b64 } from "./x402.ts";

export const ERC8004_REGISTRY_ARC_TESTNET = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const MAX_BODY = 64 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new ShopError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  const body = parseJson(Buffer.concat(chunks).toString("utf8"));
  if (body === undefined) throw new ShopError(400, "body must be JSON");
  return body;
}

export function statusJson(shop: Shop) {
  const r = shop.state.record;
  const paid = r.orders.reduce((a, o) => a + BigInt(o.total), 0n);
  const refunded = r.orders.filter((o) => o.refund).reduce((a, o) => a + BigInt(o.total), 0n);
  return {
    shop: r.origin, storefront: shop.cfg.publicOrigin, mode: shop.cfg.mock ? "mock" : "arc-testnet", ownership: r.verified,
    killSwitch: shop.state.killed(), selling: shop.closed() === null, closedBecause: shop.closed(),
    heartbeat: shop.heartbeat, lastSync: r.lastSync, lastError: r.lastError,
    orders: r.orders.length, paidUsdc: fromAtomic(paid), refunds: r.orders.filter((o) => o.refund).length, refundedUsdc: fromAtomic(refunded),
    awaitingShopOrder: r.orders.filter((o) => o.shopOrder === null).length, escalations: r.escalations, scores: r.scores.slice(-30),
    recentOrders: r.orders.slice(-20).reverse().map(publicOrder),
  };
}

async function statusPage(shop: Shop): Promise<string> {
  const s = statusJson(shop);
  const events = (await shop.state.recent(15)).map(({ ts, event, ...rest }) => `<tr><td>${esc(String(ts).slice(11, 19))}</td><td><b>${esc(event)}</b></td><td class="small"><code>${esc(JSON.stringify(rest).slice(0, 220))}</code></td></tr>`).join("");
  const row = (k: string, v: unknown) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
  const orders = s.recentOrders.map((o) => `<tr><td><code>${esc(o.id)}</code></td><td>${esc(o.items.map((i) => `${i.quantity} x ${i.title}`).join(", "))}</td><td class="n">${esc(o.totalUsdc)}</td><td>${esc(o.status)}</td><td>${esc(o.shopOrder ?? "pending")}</td></tr>`).join("");
  const esc8 = s.escalations.slice(-10).reverse().map((e) => `<tr><td>${esc(e.at.slice(0, 19))}</td><td><code>${esc(e.orderId)}</code></td><td>${esc(e.reason)}</td><td>${esc(e.why)}</td></tr>`).join("");
  return page(
    "Status · agent storefront",
    `<meta http-equiv="refresh" content="5"><p class="small"><a href="/">Storefront</a> · <a href="/status.json">JSON</a></p><h1>Status</h1>
<p class="${s.selling ? "pass" : "fail"}"><b>${s.selling ? "Selling" : `Not selling: ${esc(s.closedBecause)}`}</b></p>
<div class="card scroll"><table>${row("Shop", s.shop)}${row("Mode", s.mode)}${row("Ownership", s.ownership ? `${s.ownership.method}, ${s.ownership.at}` : "not proven")}${row("Kill switch", s.killSwitch ? "ON" : "off")}${row("Heartbeat", s.heartbeat)}${row("Last sync", s.lastSync ?? "never")}${row("Last error", s.lastError ?? "none")}${row("Orders", `${s.orders} (${s.paidUsdc} USDC), ${s.awaitingShopOrder} not yet in the shop`)}${row("Refunds", `${s.refunds} (${s.refundedUsdc} USDC)`)}${row("Escalated to owner", s.escalations.length)}${row("Score", s.scores.length ? s.scores.map((x) => x.score).join(" → ") : "not scored yet")}</table></div>
<h2>What it just did, and why</h2><div class="card scroll"><table><tr><th>UTC</th><th>Event</th><th>Inputs and outcome (from the audit trail)</th></tr>${events || '<tr><td colspan="3" class="muted">Nothing yet.</td></tr>'}</table></div>
<h2>Recent orders</h2><div class="card scroll"><table><tr><th>Order</th><th>Items</th><th class="n">USDC</th><th>Status</th><th>Shop order</th></tr>${orders || '<tr><td colspan="5" class="muted">None yet.</td></tr>'}</table></div>
<h2>Escalated to the owner</h2><div class="card scroll"><table><tr><th>When</th><th>Order</th><th>Reason</th><th>Why not paid</th></tr>${esc8 || '<tr><td colspan="4" class="muted">None.</td></tr>'}</table></div>`,
  );
}

/** The agent storefront for one owner-verified shop. */
export function storefront(shop: Shop, adminToken: string | undefined): Server {
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const isText = typeof body === "string";
      res.writeHead(status, { "content-type": isText ? "text/plain; charset=utf-8" : "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE", ...headers });
      res.end(isText ? body : JSON.stringify(body, null, 1));
    };
    const html = (body: string) => send(200, body, { "content-type": "text/html; charset=utf-8" });
    const paidOrTerms = (out: OrderOutcome) => {
      if (out.kind === "payment_required") return send(402, out.required, { "PAYMENT-REQUIRED": b64(out.required) });
      return send(200, { order: publicOrder(out.order), refundToken: out.order.refundToken, refund: "POST /refunds { orderId, refundToken, reason }" }, { "PAYMENT-RESPONSE": b64(out.settlement) });
    };
    try {
      const url = new URL(req.url ?? "/", shop.cfg.publicOrigin);
      const path = url.pathname;
      const payment = req.headers["payment-signature"];
      const header = Array.isArray(payment) ? payment[0] : payment;
      const self = shop.cfg.publicOrigin + path;

      if (req.method === "GET") {
        if (path === "/") return html(pub.homePage(shop));
        if (path === "/healthz") return send(200, "ok");
        if (path === "/robots.txt") return send(200, pub.robotsTxt(shop));
        if (path === "/llms.txt") return send(200, pub.llmsTxt(shop));
        if (path === "/sitemap.xml") return send(200, pub.sitemapXml(shop), { "content-type": "application/xml" });
        if (path === "/products.json") return send(200, pub.productsJson(shop));
        if (path === "/catalog") return send(200, pub.catalogJson(shop));
        if (path === "/openapi.json") return send(200, pub.openApi(shop));
        if (path === "/.well-known/x402") return send(200, pub.x402Manifest(shop));
        if (path === "/.well-known/agent-card.json" || path === "/.well-known/agent.json") return send(200, pub.agentCard(shop));
        if (path === "/.well-known/agent-registration.json") return send(200, pub.agentRegistration(shop, ERC8004_REGISTRY_ARC_TESTNET));
        if (path === "/.well-known/ucp" && shop.ucpProfile) return send(200, shop.ucpProfile, { "content-type": "application/json" });
        if (path === "/status") return html(await statusPage(shop));
        if (path === "/status.json") return send(200, statusJson(shop));
        const product = /^\/products\/([^/]+)$/.exec(path);
        const p = product && shop.catalog?.products.find((x) => x.handle === decodeURIComponent(product[1]!));
        if (p) return html(pub.productPage(shop, p));
        const buy = /^\/buy\/([^/]+)$/.exec(path);
        if (buy) return paidOrTerms(await shop.order([{ variantId: decodeURIComponent(buy[1]!), quantity: 1 }], header, self));
        const order = /^\/orders\/([^/]+)$/.exec(path);
        const o = order && shop.findOrder(order[1]);
        if (o) return send(200, publicOrder(o));
        return send(404, { error: "not found" });
      }
      if (req.method === "POST") {
        if (path === "/admin/kill" || path === "/admin/resume") {
          const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
          if (!adminToken || given.length !== adminToken.length || !timingSafeEqual(given, Buffer.from(adminToken))) return send(401, { error: "admin token required" });
          await shop.state.kill(path === "/admin/kill", "admin endpoint");
          return send(200, { killSwitch: shop.state.killed() });
        }
        const body = await readJson(req);
        const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
        if (path === "/orders") return paidOrTerms(await shop.order(b.items, header, self));
        if (path === "/refunds") return send(200, await shop.refund(b.orderId, b.refundToken, b.reason));
        if (path === "/mcp" || path === "/a2a") {
          const out = path === "/mcp" ? await handleMcp(shop, body) : handleA2a(shop, body);
          return out.body === undefined ? (res.writeHead(out.status), res.end()) : send(out.status, out.body);
        }
        return send(404, { error: "not found" });
      }
      if (req.method === "OPTIONS") return send(204, "", { "access-control-allow-headers": "content-type, payment-signature", "access-control-allow-methods": "GET, POST" });
      return send(405, { error: "method not allowed" });
    } catch (err) {
      if (err instanceof ShopError) return send(err.status, { error: err.message });
      console.error(`storefront: ${req.method} ${req.url}: ${(err as Error).stack}`);
      shop.state.record.lastError = `${req.method} ${req.url}: ${(err as Error).message}`;
      send(500, { error: "internal error" });
    }
  });
}
