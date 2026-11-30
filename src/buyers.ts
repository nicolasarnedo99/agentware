import { randomBytes } from "node:crypto";
import { isRecord, parseJson } from "./score/util.ts";
import { b64, type PaymentPayload, type Requirement } from "./shop/x402.ts";

// Three scripted test buyer agents. They speak real x402 v2 and MCP over HTTP, but their
// payments are unsigned, so they only work against the mock facilitator (mock mode).
// On Arc testnet, pay with a real wallet instead (for example the Circle CLI).

type Json = Record<string, any>;
export type Log = (line: string) => void;

/** An x402 v2 "exact" payment for the given requirement, with a placeholder signature. */
export function mockPayment(req: Requirement, from: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: PaymentPayload = {
    x402Version: 2,
    accepted: { ...req },
    payload: { signature: "0x" + "00".repeat(65), authorization: { from, to: req.payTo, value: req.amount, validAfter: "0", validBefore: String(now + req.maxTimeoutSeconds), nonce: "0x" + randomBytes(32).toString("hex") } },
  };
  return b64(payload);
}

async function http(url: string, init: RequestInit = {}): Promise<{ status: number; headers: Headers; json: Json }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const body = parseJson(await res.text());
  return { status: res.status, headers: res.headers, json: isRecord(body) ? body : {} };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) => http(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

function requirementOf(res: { status: number; headers: Headers }): Requirement {
  const header = res.headers.get("payment-required");
  if (res.status !== 402 || !header) throw new Error(`expected HTTP 402 with PAYMENT-REQUIRED, got ${res.status}`);
  return JSON.parse(Buffer.from(header, "base64").toString("utf8")).accepts[0] as Requirement;
}

/** Buyer 1, raw x402: discover the manifest, hit a payable route, get 402, pay, get the order. */
export async function x402Buyer(storefront: string, wallet: string, log: Log): Promise<Json> {
  const manifest = await http(`${storefront}/.well-known/x402`);
  const route = (manifest.json.resources as Json[]).find((r) => r.method === "GET");
  if (!route) throw new Error("x402 manifest lists no GET route");
  log(`found ${manifest.json.resources.length} payable routes; trying ${route.url}`);
  const unpaid = await http(route.url);
  const req = requirementOf(unpaid);
  log(`402: ${Number(req.amount) / 1e6} USDC to ${req.payTo} on ${req.network}`);
  const paid = await http(route.url, { headers: { "PAYMENT-SIGNATURE": mockPayment(req, wallet) } });
  if (paid.status !== 200) throw new Error(`payment refused: HTTP ${paid.status} ${JSON.stringify(paid.json)}`);
  log(`paid: order ${paid.json.order.id}, shop order ${paid.json.order.shopOrder}, tx ${paid.json.order.transaction.slice(0, 18)}…`);
  return paid.json;
}

/** Buyer 2, MCP: list tools, search, quote, place the order with the payment inside the tool call, check status. */
export async function mcpBuyer(storefront: string, wallet: string, log: Log, query = "tee"): Promise<Json> {
  let id = 0;
  const rpc = async (method: string, params: Json = {}) => {
    const res = await post(`${storefront}/mcp`, { jsonrpc: "2.0", id: ++id, method, params });
    if (res.json.error) throw new Error(`MCP ${method}: ${res.json.error.message}`);
    return res.json.result as Json;
  };
  const call = async (name: string, args: Json) => {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result.isError) throw new Error(`MCP tool ${name}: ${result.content[0].text}`);
    return result.structuredContent as Json;
  };
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-test-buyer", version: "1.0.0" } });
  const tools = (await rpc("tools/list")).tools as Json[];
  log(`MCP tools: ${tools.map((t) => t.name).join(", ")}`);
  const found = (await call("search_products", { query })).products as Json[];
  const variant = found.flatMap((p) => p.variants as Json[]).find((v) => v.available);
  if (!variant) throw new Error(`nothing in stock matches "${query}"`);
  const items = [{ variantId: variant.id, quantity: 2 }];
  const quote = await call("quote", { items });
  log(`quote for 2 x ${variant.title}: ${quote.totalUsdc} USDC`);
  const terms = await call("place_order", { items });
  const req = terms.paymentRequired.accepts[0] as Requirement;
  const placed = await call("place_order", { items, payment: mockPayment(req, wallet) });
  const status = await call("order_status", { orderId: placed.order.id });
  log(`paid over MCP: order ${status.id} is ${status.status}, shop order ${status.shopOrder}`);
  return placed;
}

/** Buyer 3: buys, then asks for a refund in its own words. */
export async function refundAsker(storefront: string, wallet: string, reason: string, log: Log): Promise<Json> {
  const bought = await x402Buyer(storefront, wallet, () => {});
  log(`bought order ${bought.order.id} (${bought.order.totalUsdc} USDC), now asks: "${reason}"`);
  const res = await post(`${storefront}/refunds`, { orderId: bought.order.id, refundToken: bought.refundToken, reason });
  if (res.status !== 200) throw new Error(`refund request failed: HTTP ${res.status} ${JSON.stringify(res.json)}`);
  log(res.json.status === "refunded" ? `refunded to the payer (${res.json.reason}), tx ${res.json.order.refund.transaction.slice(0, 18)}…` : `not paid, escalated to the owner (${res.json.reason}): ${res.json.why}`);
  return res.json;
}
