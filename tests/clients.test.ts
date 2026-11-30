import { afterEach, describe, expect, it, vi } from "vitest";
import { mockPayment } from "../src/buyers.ts";
import { shopifyAdmin } from "../src/shop/shopify.ts";
import type { Order } from "../src/shop/state.ts";
import { circleFacilitator, decodePayment, requirement } from "../src/shop/x402.ts";

// The real-mode clients have not met the real services. These tests pin the requests they send
// to the shapes recorded in docs/VERIFY.md, and what they make of the documented answers.

type Call = { url: string; headers: Record<string, string>; body: any };
function stubFetch(answer: (call: Call) => { status?: number; json: unknown }): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    const call = { url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
    calls.push(call);
    const a = answer(call);
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const req = requirement(18_000_000n, "0x00000000000000000000000000000000000000Aa");
const payment = decodePayment(mockPayment(req, "0x1111111111111111111111111111111111111111"))!;

describe("Circle facilitator client", () => {
  it("sends the payment and the advertised requirement to /verify and /settle with a Bearer key", async () => {
    const calls = stubFetch((c) => ({ json: c.url.endsWith("/verify") ? { isValid: true, payer: "0xabc" } : { success: true, transaction: "0xhash", network: "eip155:5042002", payer: "0xabc" } }));
    const f = circleFacilitator("test-key");
    expect(await f.verify(payment, req)).toMatchObject({ isValid: true, payer: "0xabc" });
    expect(await f.settle(payment, req)).toMatchObject({ success: true, transaction: "0xhash" });
    expect(calls.map((c) => c.url)).toEqual(["https://api.circle.com/v1/facilitator/x402/verify", "https://api.circle.com/v1/facilitator/x402/settle"]);
    for (const c of calls) {
      expect(c.headers.authorization).toBe("Bearer test-key");
      expect(c.body).toEqual({ x402Version: 2, paymentPayload: payment, paymentRequirements: req });
    }
  });
  it("does not treat Circle's pending settlement (200, success false) as paid", async () => {
    stubFetch(() => ({ json: { success: false, errorReason: "settlement_pending", transaction: "", network: "eip155:5042002" } }));
    expect(await circleFacilitator("k").settle(payment, req)).toMatchObject({ success: false, errorReason: "settlement_pending" });
  });
  it("throws on an error status instead of guessing", async () => {
    stubFetch(() => ({ status: 403, json: { code: 403, message: "registration_required" } }));
    await expect(circleFacilitator("k").settle(payment, req)).rejects.toThrow(/HTTP 403/);
  });
});

describe("Shopify Admin client", () => {
  const order = { id: "abc123", items: [{ variantId: "1011", title: "Canvas Tote", quantity: 2, unitPrice: "18000000" }], total: "36000000", payer: "0xabc", transaction: "0xhash", shopOrder: "gid://shopify/Order/1" } as Order;
  it("creates a paid order with an external USDC transaction and obeys inventory", async () => {
    const calls = stubFetch(() => ({ json: { data: { orderCreate: { order: { id: "gid://shopify/Order/1", name: "#1001" }, userErrors: [] } } } }));
    expect(await shopifyAdmin("dev.myshopify.com", "tok").createPaidOrder(order)).toBe("gid://shopify/Order/1");
    const c = calls[0]!;
    expect(c.url).toBe("https://dev.myshopify.com/admin/api/2026-10/graphql.json");
    expect(c.headers["x-shopify-access-token"]).toBe("tok");
    expect(c.body.variables.order).toMatchObject({
      lineItems: [{ variantId: "gid://shopify/ProductVariant/1011", quantity: 2 }],
      financialStatus: "PAID",
      transactions: [{ kind: "SALE", status: "SUCCESS", authorizationCode: "0xhash", amountSet: { shopMoney: { amount: "36.00", currencyCode: "USD" } }, test: true }],
    });
    expect(c.body.variables.options).toEqual({ inventoryBehaviour: "DECREMENT_OBEYING_POLICY" });
  });
  it("fails loudly on userErrors, so the order stays marked as not yet in the shop", async () => {
    stubFetch(() => ({ json: { data: { orderCreate: { order: null, userErrors: [{ field: ["lineItems"], message: "Variant is out of stock" }] } } } }));
    await expect(shopifyAdmin("dev.myshopify.com", "tok").createPaidOrder(order)).rejects.toThrow(/out of stock/);
  });
  it("records a refund against the order with a stable idempotency key", async () => {
    const calls = stubFetch(() => ({ json: { data: { refundCreate: { refund: { id: "r1" }, userErrors: [] } } } }));
    const admin = shopifyAdmin("dev.myshopify.com", "tok");
    await admin.recordRefund(order, "0xrefund");
    await admin.recordRefund(order, "0xrefund");
    const key = /@idempotent\(key: "([0-9a-f-]{36})"\)/.exec(calls[0]!.body.query)?.[1];
    expect(key).toBeTruthy();
    expect(calls[1]!.body.query).toContain(key!);
    expect(calls[0]!.body.variables.input).toMatchObject({ orderId: "gid://shopify/Order/1", transactions: [{ kind: "REFUND", amount: "36.00", orderId: "gid://shopify/Order/1" }] });
  });
  it("reports the domains the credential controls, for ownership proof", async () => {
    stubFetch(() => ({ json: { data: { shop: { myshopifyDomain: "dev.myshopify.com", primaryDomain: { host: "shop.example" } } } } }));
    expect(await shopifyAdmin("dev.myshopify.com", "tok").domains()).toEqual(["dev.myshopify.com", "shop.example"]);
  });
});
