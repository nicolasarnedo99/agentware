import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Fetcher } from "../score/fetcher.ts";
import { isOk, isRecord, parseJson } from "../score/util.ts";
import { findVariant, fromAtomic, loadCatalog, type Catalog } from "./catalog.ts";
import { requireOwned } from "./ownership.ts";
import { classify, decide, type RefundPolicy, type Wallet } from "./refunds.ts";
import type { ShopAdmin } from "./shopify.ts";
import type { Order, ShopState } from "./state.ts";
import { decodePayment, mismatch, paymentRequired, requirement, type Facilitator, type SettleResult } from "./x402.ts";

export interface ShopConfig {
  publicOrigin: string; // the agent storefront's own origin
  payTo: string; // the shop's USDC address on Arc testnet
  mock: boolean;
  orderCap: bigint; // atomic USDC, per order
  policy: RefundPolicy;
  anthropicKey?: string;
  agentId?: string; // ERC-8004 agent id, once registered
  maxCatalogAgeMs: number; // stop selling when the last good sync is older than this
}

export interface ShopDeps {
  state: ShopState;
  fetcher: Fetcher;
  facilitator: Facilitator;
  admin: ShopAdmin;
  wallet?: Wallet; // without one, approved refunds are escalated, never claimed as paid
}

export class ShopError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Quote {
  lines: Order["items"];
  total: bigint;
}

export type OrderOutcome =
  | { kind: "payment_required"; required: ReturnType<typeof paymentRequired> }
  | { kind: "paid"; order: Order; settlement: SettleResult };

export type PublicOrder = Omit<Order, "refundToken" | "nonce"> & { totalUsdc: string };
export const publicOrder = ({ refundToken: _t, nonce: _n, ...o }: Order): PublicOrder => ({ ...o, totalUsdc: fromAtomic(BigInt(o.total)) });

const DAY = 86_400_000;

/** One owner-verified shop: catalog from the shop, orders paid over x402, refunds by policy. */
export class Shop {
  catalog: Catalog | null = null;
  ucpProfile: string | null = null; // the shop's own UCP profile, mirrored so card buyers find its checkout
  heartbeat = new Date().toISOString();
  readonly cfg: ShopConfig;
  readonly state: ShopState;
  private readonly deps: ShopDeps;
  private readonly busy = new Set<string>(); // payment nonces and order ids being processed

  constructor(cfg: ShopConfig, deps: ShopDeps) {
    requireOwned(deps.state); // the guardrail: no Shop object exists for an unproven shop
    this.cfg = cfg;
    this.deps = deps;
    this.state = deps.state;
  }

  /** Why nothing can be sold right now, or null. */
  closed(): string | null {
    if (this.state.killed()) return "kill switch is on: nothing is sold or refunded";
    if (!this.catalog) return "catalog not synced yet";
    if (Date.now() - Date.parse(this.catalog.syncedAt) > this.cfg.maxCatalogAgeMs) return "catalog is stale: the shop could not be read, so prices are not trusted";
    return null;
  }

  /** Price a cart from the shop's own catalog. Nothing in `items` but ids and quantities is used. */
  quote(items: unknown): Quote {
    const closed = this.closed();
    if (closed) throw new ShopError(503, closed);
    if (!Array.isArray(items) || items.length === 0 || items.length > 20) throw new ShopError(400, "items must be an array of 1 to 20 { variantId, quantity }");
    const lines: Quote["lines"] = [];
    let total = 0n;
    for (const it of items) {
      const quantity = isRecord(it) ? it.quantity ?? 1 : NaN;
      if (!isRecord(it) || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new ShopError(400, "each item needs a variantId and a whole quantity from 1 to 20");
      const v = findVariant(this.catalog!, String(it.variantId));
      if (!v) throw new ShopError(404, `no variant ${String(it.variantId)} in the catalog`);
      if (!v.available) throw new ShopError(409, `${v.title} is sold out`);
      lines.push({ variantId: v.id, title: v.title, quantity, unitPrice: v.price.toString() });
      total += v.price * BigInt(quantity);
    }
    if (total > this.cfg.orderCap) throw new ShopError(422, `order total ${fromAtomic(total)} USDC is above the per-order cap of ${fromAtomic(this.cfg.orderCap)} USDC`);
    return { lines, total };
  }

  /** No payment header: the 402 terms. With one: verify, settle, then create the order in the shop. */
  async order(items: unknown, paymentHeader: string | undefined, resourceUrl: string): Promise<OrderOutcome> {
    const q = this.quote(items);
    const req = requirement(q.total, this.cfg.payTo);
    const description = `${q.lines.map((l) => `${l.quantity} x ${l.title}`).join(", ")} from ${this.catalog!.shopName}: ${fromAtomic(q.total)} USDC`;
    const terms = (error?: string): OrderOutcome => ({ kind: "payment_required", required: paymentRequired(resourceUrl, description, req, error) });
    if (!paymentHeader) return terms();

    const p = decodePayment(paymentHeader);
    if (!p) throw new ShopError(400, "PAYMENT-SIGNATURE is not a base64 x402 v2 exact payload");
    const nonce = p.payload.authorization.nonce.toLowerCase();
    const seen = this.state.record.orders.find((o) => o.nonce === nonce);
    if (seen) throw new ShopError(409, `this payment was already used for order ${seen.id}`);
    const bad = mismatch(p, req);
    if (bad) return terms(bad);
    if (this.busy.has(nonce)) throw new ShopError(409, "this payment is being processed");
    this.busy.add(nonce);
    try {
      const verified = await this.deps.facilitator.verify(p, req);
      if (!verified.isValid) {
        await this.state.audit("payment_rejected", { step: "verify", reason: verified.invalidReason, payer: verified.payer, amount: req.amount, items: q.lines });
        return terms(verified.invalidReason ?? "payment not valid");
      }
      // Settling moves money: check the kill switch again, so a payment in flight is dropped, not finished.
      if (this.state.killed()) throw new ShopError(503, "kill switch is on: the payment was not settled");
      const settlement = await this.deps.facilitator.settle(p, req);
      if (!settlement.success) {
        await this.state.audit("payment_rejected", { step: "settle", reason: settlement.errorReason, payer: settlement.payer, amount: req.amount, items: q.lines });
        return terms(settlement.errorReason ?? "settlement failed");
      }
      const order: Order = {
        id: randomBytes(8).toString("hex"),
        createdAt: new Date().toISOString(),
        items: q.lines,
        total: q.total.toString(),
        payer: settlement.payer ?? p.payload.authorization.from,
        nonce,
        transaction: settlement.transaction,
        network: settlement.network,
        refundToken: randomBytes(16).toString("hex"),
        shopOrder: null,
        status: "paid",
      };
      this.state.record.orders.push(order);
      await this.state.save();
      await this.state.audit("order_paid", { order: order.id, payer: order.payer, total: order.total, transaction: order.transaction, network: order.network, items: order.items });
      await this.createShopOrder(order); // if the shop's API is down the money is already in: the loop retries
      return { kind: "paid", order, settlement };
    } finally {
      this.busy.delete(nonce);
    }
  }

  private async createShopOrder(order: Order): Promise<void> {
    try {
      order.shopOrder = await this.deps.admin.createPaidOrder(order);
      await this.state.audit("shop_order_created", { order: order.id, shopOrder: order.shopOrder });
    } catch (err) {
      this.state.record.lastError = `order ${order.id} paid but not yet created in the shop: ${(err as Error).message}`;
      await this.state.audit("shop_order_failed", { order: order.id, error: (err as Error).message });
    }
    await this.state.save();
  }

  findOrder(id: unknown): Order | undefined {
    return this.state.record.orders.find((o) => o.id === id);
  }

  /**
   * A refund request. The model (or the rules) labels the reason; the policy in code decides;
   * money only ever goes back to the order's payer, on the rail it came in on.
   * Anything outside the policy is escalated to the owner and not paid.
   */
  async refund(orderId: unknown, token: unknown, text: unknown): Promise<{ status: "refunded" | "escalated"; order: PublicOrder; reason: string; why?: string }> {
    if (this.state.killed()) throw new ShopError(503, "kill switch is on: nothing is sold or refunded");
    const order = this.findOrder(orderId);
    const given = Buffer.from(String(token ?? ""));
    if (!order || given.length !== order.refundToken.length || !timingSafeEqual(given, Buffer.from(order.refundToken))) throw new ShopError(404, "no order with that id and refund token");
    if (typeof text !== "string" || text.trim() === "") throw new ShopError(400, "reason must say why you want a refund");
    if (order.status === "refunded") return { status: "refunded", order: publicOrder(order), reason: order.refund!.reason };
    if (this.busy.has(order.id)) throw new ShopError(409, "a refund for this order is being processed");
    this.busy.add(order.id);
    try {
      const { reason, by } = await classify(text, this.cfg.anthropicKey);
      const since = Date.now() - DAY;
      const refundedToday = this.state.record.orders.filter((o) => o.refund && Date.parse(o.refund.at) > since).reduce((a, o) => a + BigInt(o.total), 0n);
      const decision = decide(order, reason, this.cfg.policy, refundedToday);
      const inputs = { order: order.id, payer: order.payer, total: order.total, text: text.slice(0, 500), reason, classifiedBy: by, refundedToday: refundedToday.toString() };
      const escalate = async (why: string) => {
        this.state.record.escalations.push({ at: new Date().toISOString(), orderId: order.id, reason, why });
        await this.state.save();
        await this.state.audit("refund_escalated", { ...inputs, why });
        return { status: "escalated" as const, order: publicOrder(order), reason, why: `${why}; the shop owner will review it` };
      };
      if (!decision.refund) return await escalate(decision.why);
      if (!this.deps.wallet) return await escalate("within policy, but no refund wallet is configured");
      if (this.state.killed()) throw new ShopError(503, "kill switch is on: nothing is sold or refunded");
      let transaction: string;
      try {
        transaction = await this.deps.wallet.send(order.payer, BigInt(order.total), `refund ${order.id}`);
      } catch (err) {
        return await escalate(`within policy, but the transfer failed: ${(err as Error).message}`);
      }
      order.status = "refunded";
      order.refund = { at: new Date().toISOString(), reason, transaction };
      await this.state.save();
      await this.state.audit("refund_paid", { ...inputs, to: order.payer, transaction });
      if (order.shopOrder) {
        await this.deps.admin.recordRefund(order, transaction).catch(async (err: Error) => {
          this.state.record.lastError = `refund of ${order.id} paid but not recorded in the shop: ${err.message}`;
          await this.state.audit("shop_refund_record_failed", { order: order.id, error: err.message });
          await this.state.save();
        });
      }
      return { status: "refunded", order: publicOrder(order), reason };
    } finally {
      this.busy.delete(order.id);
    }
  }

  /** One loop tick: re-read the shop, mirror its UCP profile, retry orders the shop has not got yet. */
  async sync(): Promise<void> {
    this.heartbeat = new Date().toISOString();
    if (this.state.killed()) return;
    const rec = this.state.record;
    try {
      const catalog = await loadCatalog(rec.origin, this.deps.fetcher);
      const ucp = await this.deps.fetcher(`${rec.origin}/.well-known/ucp`);
      const doc = isOk(ucp) ? parseJson(ucp.body) : undefined;
      this.ucpProfile = isRecord(doc) && isRecord(doc.ucp) ? ucp.body : null;
      this.catalog = catalog;
      rec.lastSync = catalog.syncedAt;
      rec.lastError = catalog.skipped.length ? `left out of the catalog: ${catalog.skipped.slice(0, 5).join("; ")}` : null;
    } catch (err) {
      rec.lastError = `sync failed: ${(err as Error).message}`;
      await this.state.audit("sync_failed", { error: (err as Error).message });
    }
    for (const o of rec.orders.filter((o) => o.shopOrder === null && o.status === "paid")) await this.createShopOrder(o);
    await this.state.save();
  }
}
