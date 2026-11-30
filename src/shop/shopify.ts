import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { fromAtomic } from "./catalog.ts";
import { stableUuid, type Order } from "./state.ts";

/** The seller's own system. Fulfilment stays there: we only create the paid order and record refunds. */
export interface ShopAdmin {
  /** Domains this credential controls. Used as ownership proof. */
  domains(): Promise<string[]>;
  createPaidOrder(order: Order): Promise<string>;
  recordRefund(order: Order, transaction: string): Promise<void>;
}

/** Mock Shopify for the fixture shop: writes what it would have sent to mock-shopify.jsonl. */
export function mockAdmin(dir: string, domain: string): ShopAdmin {
  const log = (entry: Record<string, unknown>) => appendFile(join(dir, "mock-shopify.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  return {
    domains: async () => [domain],
    async createPaidOrder(order) {
      const name = `#M${order.id.slice(0, 6).toUpperCase()}`;
      await log({ op: "orderCreate", name, total: fromAtomic(BigInt(order.total)), items: order.items, transaction: order.transaction });
      return name;
    },
    recordRefund: (order, transaction) => log({ op: "refundCreate", order: order.shopOrder, total: fromAtomic(BigInt(order.total)), transaction }),
  };
}

/**
 * Shopify Admin GraphQL (docs/VERIFY.md: orderCreate with financialStatus PAID and an external
 * SALE transaction; refundCreate only records the refund, the USDC goes back on-chain).
 * NOT yet run against a store: it needs the owner's token.
 */
export function shopifyAdmin(storeDomain: string, token: string, apiVersion = "2026-10"): ShopAdmin {
  async function gql(query: string, variables: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const res = await fetch(`https://${storeDomain}/admin/api/${apiVersion}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shopify-access-token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { data?: Record<string, any>; errors?: unknown };
    if (!res.ok || body.errors || !body.data) throw new Error(`Shopify Admin API HTTP ${res.status}: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    return body.data;
  }
  const userErrors = (op: string, errs: unknown) => {
    if (Array.isArray(errs) && errs.length) throw new Error(`Shopify ${op}: ${JSON.stringify(errs).slice(0, 300)}`);
  };
  const money = (order: Order) => ({ shopMoney: { amount: fromAtomic(BigInt(order.total)), currencyCode: "USD" } });
  return {
    async domains() {
      const d = await gql("{ shop { myshopifyDomain primaryDomain { host } } }");
      return [d.shop.myshopifyDomain, d.shop.primaryDomain?.host].filter(Boolean);
    },
    async createPaidOrder(order) {
      const d = await gql(
        `mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) { orderCreate(order: $order, options: $options) { order { id name } userErrors { field message } } }`,
        {
          order: {
            lineItems: order.items.map((i) => ({ variantId: `gid://shopify/ProductVariant/${i.variantId}`, quantity: i.quantity })),
            financialStatus: "PAID",
            note: `Paid in USDC over x402 by ${order.payer}. Agentware order ${order.id}.`,
            transactions: [{ kind: "SALE", status: "SUCCESS", gateway: "USDC (Arc testnet)", authorizationCode: order.transaction, amountSet: money(order), test: true }],
          },
          options: { inventoryBehaviour: "DECREMENT_OBEYING_POLICY" },
        },
      );
      userErrors("orderCreate", d.orderCreate.userErrors);
      return d.orderCreate.order.id as string;
    },
    async recordRefund(order, transaction) {
      const d = await gql(
        `mutation($input: RefundInput!) { refundCreate(input: $input) @idempotent(key: "${stableUuid(`refund ${order.id}`)}") { refund { id } userErrors { field message } } }`,
        { input: { orderId: order.shopOrder, note: `Refunded in USDC, tx ${transaction}`, transactions: [{ orderId: order.shopOrder, kind: "REFUND", gateway: "USDC (Arc testnet)", amount: fromAtomic(BigInt(order.total)) }] } },
      );
      userErrors("refundCreate", d.refundCreate.userErrors);
    },
  };
}
