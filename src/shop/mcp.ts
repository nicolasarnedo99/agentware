import { isRecord } from "../score/util.ts";
import { fromAtomic } from "./catalog.ts";
import { catalogJson } from "./publish.ts";
import { publicOrder, ShopError, type Shop } from "./shop.ts";

// MCP over Streamable HTTP, stateless: every POST is one JSON-RPC message answered with JSON.

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const ITEMS = { type: "array", description: "Cart lines", items: obj({ variantId: { type: "string" }, quantity: { type: "integer", minimum: 1, maximum: 20 } }, ["variantId"]) };

export const TOOLS = [
  { name: "search_products", description: "Search the shop's catalog. Prices are in USDC. Empty query lists everything.", inputSchema: obj({ query: { type: "string" } }) },
  { name: "get_product", description: "One product with its variants, prices in USDC and stock.", inputSchema: obj({ handle: { type: "string", description: "Product handle or id" } }, ["handle"]) },
  { name: "quote", description: "Price a cart from the shop's catalog. Returns the exact total in USDC.", inputSchema: obj({ items: ITEMS }, ["items"]) },
  { name: "place_order", description: "Buy a cart. Without `payment` it returns the x402 v2 payment requirements (USDC on Arc testnet). Call again with `payment`: the base64 PaymentPayload you would send as the PAYMENT-SIGNATURE header.", inputSchema: obj({ items: ITEMS, payment: { type: "string" } }, ["items"]) },
  { name: "order_status", description: "Status of an order by id.", inputSchema: obj({ orderId: { type: "string" } }, ["orderId"]) },
  { name: "request_refund", description: "Ask for a refund. Decided by the shop's policy; paid only to the original payer; anything outside the policy is escalated to the owner.", inputSchema: obj({ orderId: { type: "string" }, refundToken: { type: "string" }, reason: { type: "string" } }, ["orderId", "refundToken", "reason"]) },
];

function search(shop: Shop, query: string) {
  const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const all = catalogJson(shop).products;
  return words.length ? all.filter((p) => words.some((w) => `${p.title} ${p.description}`.toLowerCase().includes(w))) : all;
}

async function callTool(shop: Shop, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "search_products":
      return { products: search(shop, String(args.query ?? "")) };
    case "get_product": {
      const p = catalogJson(shop).products.find((p) => p.handle === args.handle || p.id === String(args.handle));
      if (!p) throw new ShopError(404, `no product ${String(args.handle)}`);
      return p;
    }
    case "quote": {
      const q = shop.quote(args.items);
      return { lines: q.lines, total: q.total.toString(), totalUsdc: fromAtomic(q.total) };
    }
    case "place_order": {
      const out = await shop.order(args.items, typeof args.payment === "string" ? args.payment : undefined, `${shop.cfg.publicOrigin}/orders`);
      if (out.kind === "payment_required") return { status: "payment_required", paymentRequired: out.required, next: "Sign the payment and call place_order again with the same items and `payment`, or POST the same items to /orders with a PAYMENT-SIGNATURE header." };
      return { status: "paid", order: publicOrder(out.order), refundToken: out.order.refundToken, settlement: out.settlement };
    }
    case "order_status": {
      const o = shop.findOrder(args.orderId);
      if (!o) throw new ShopError(404, "no such order");
      return publicOrder(o);
    }
    case "request_refund":
      return shop.refund(args.orderId, args.refundToken, args.reason);
    default:
      throw new ShopError(404, `unknown tool ${name}`);
  }
}

type Rpc = { status: number; body?: unknown };

export async function handleMcp(shop: Shop, msg: unknown): Promise<Rpc> {
  if (!isRecord(msg) || typeof msg.method !== "string") return { status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "expected one JSON-RPC request" } } };
  if (msg.id === undefined) return { status: 202 }; // a notification
  const reply = (result: unknown): Rpc => ({ status: 200, body: { jsonrpc: "2.0", id: msg.id, result } });
  const params = isRecord(msg.params) ? msg.params : {};
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: `${shop.catalog?.shopName ?? "shop"} agent storefront`, version: "1.0.0" } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call":
      try {
        const data = await callTool(shop, String(params.name), isRecord(params.arguments) ? params.arguments : {});
        return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
      } catch (err) {
        if (!(err instanceof ShopError)) throw err;
        return reply({ content: [{ type: "text", text: err.message }], isError: true });
      }
    default:
      return { status: 200, body: { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method ${msg.method} not found` } } };
  }
}

/**
 * The A2A endpoint the agent card points at: answers a text message with matching products
 * and how to buy them. Accepts the 1.0 method name and the 0.3 one.
 * shortcut: one stateless turn, no tasks or streaming; build on an A2A SDK if agents start negotiating here.
 */
export function handleA2a(shop: Shop, msg: unknown): Rpc {
  if (!isRecord(msg) || (msg.method !== "SendMessage" && msg.method !== "message/send")) return { status: 200, body: { jsonrpc: "2.0", id: isRecord(msg) ? (msg.id ?? null) : null, error: { code: -32601, message: "only SendMessage is supported" } } };
  const message = isRecord(msg.params) && isRecord(msg.params.message) ? msg.params.message : {};
  const text = (Array.isArray(message.parts) ? message.parts : []).map((p) => (isRecord(p) && typeof p.text === "string" ? p.text : "")).join(" ");
  const found = search(shop, text).slice(0, 5);
  const lines = found.flatMap((p) => p.variants.map((v) => `${v.title}: ${v.priceUsdc} USDC, ${v.buy ? `buy with x402 at GET ${v.buy}` : "sold out"}`));
  const answer = `${lines.length ? lines.join("\n") : "Nothing in the catalog matches."}\nFull catalog: ${shop.cfg.publicOrigin}/catalog. Tools for quotes, orders and refunds: MCP at ${shop.cfg.publicOrigin}/mcp.`;
  const v1 = msg.method === "SendMessage";
  const reply = v1 ? { message: { messageId: crypto.randomUUID(), role: "ROLE_AGENT", parts: [{ text: answer }] } } : { kind: "message", messageId: crypto.randomUUID(), role: "agent", parts: [{ kind: "text", text: answer }] };
  return { status: 200, body: { jsonrpc: "2.0", id: msg.id ?? null, result: reply } };
}
