import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { Config } from "../config.ts";
import type { Fetcher } from "../score/fetcher.ts";
import { normaliseOrigin, scoreShop } from "../score/engine.ts";
import { toAtomic } from "./catalog.ts";
import { ownershipInstructions, verifyOwnership } from "./ownership.ts";
import { DEFAULT_POLICY, mockWallet } from "./refunds.ts";
import { Shop } from "./shop.ts";
import { mockAdmin, shopifyAdmin } from "./shopify.ts";
import { ShopState } from "./state.ts";
import { circleCliWallet } from "./circle.ts";
import { storefront } from "./storefront.ts";
import { circleFacilitator, mockFacilitator } from "./x402.ts";

const MOCK_PAYOUT = "0x00000000000000000000000000000000000A6E17"; // mock mode only: no key exists for it
const DAY = 86_400_000;

export interface RunningShop {
  shop: Shop;
  server: Server;
  stop(): Promise<void>;
}

/**
 * Claim a shop, prove ownership, then publish its agent storefront and start the unattended loop.
 * Throws with the instructions if ownership is not proven: nothing is published before that.
 */
export async function runShop(cfg: Config, fetcher: Fetcher, input: string, env: NodeJS.ProcessEnv = process.env): Promise<RunningShop> {
  const origin = normaliseOrigin(input);
  const state = await ShopState.open(cfg.dataDir, origin, () => randomBytes(16).toString("hex"));

  const host = new URL(origin).host;
  const admin = cfg.mock
    ? mockAdmin(state.dir, "dev-store.test") // the mock credential controls the fixture dev store, and only that
    : env.SHOPIFY_STORE_DOMAIN && env.SHOPIFY_ADMIN_TOKEN
      ? shopifyAdmin(env.SHOPIFY_STORE_DOMAIN, env.SHOPIFY_ADMIN_TOKEN)
      : undefined;
  const method = await verifyOwnership(state, { fetcher, admin, ...(cfg.mock ? { txt: async () => [] } : {}) });
  if (!method) throw new Error(`ownership of ${host} is not proven, so nothing was published.\n${ownershipInstructions(state)}`);

  if (!cfg.mock) {
    const missing = ["ARC_PAYOUT_ADDRESS", "CIRCLE_API_KEY", "SHOPIFY_STORE_DOMAIN", "SHOPIFY_ADMIN_TOKEN", "ADMIN_TOKEN"].filter((k) => !env[k]);
    if (missing.length) throw new Error(`real mode needs ${missing.join(", ")} in .env (or run with AGENTWARE_MOCK=1)`);
    if (!/^0x[0-9a-fA-F]{40}$/.test(env.ARC_PAYOUT_ADDRESS!)) throw new Error("ARC_PAYOUT_ADDRESS is not an address");
  }
  const publicOrigin = cfg.storefrontOrigin;
  const shop = new Shop(
    {
      publicOrigin,
      payTo: cfg.mock ? MOCK_PAYOUT : env.ARC_PAYOUT_ADDRESS!,
      mock: cfg.mock,
      orderCap: toAtomic(env.ORDER_CAP_USDC ?? "500"),
      policy: DEFAULT_POLICY,
      anthropicKey: env.ANTHROPIC_API_KEY || undefined,
      agentId: env.ERC8004_AGENT_ID || undefined,
      maxCatalogAgeMs: 60 * 60 * 1000,
    },
    {
      state,
      fetcher,
      facilitator: cfg.mock ? mockFacilitator() : circleFacilitator(env.CIRCLE_API_KEY!),
      admin: admin!,
      // Real refunds are opt-in: REFUND_WALLET=circle-cli sends from the payout address through the
      // Circle CLI's logged-in agent wallet. Without it an in-policy refund is escalated, never reported as paid.
      wallet: cfg.mock ? mockWallet() : env.REFUND_WALLET === "circle-cli" ? circleCliWallet(env.ARC_PAYOUT_ADDRESS!) : undefined,
    },
  );
  await shop.sync();
  if (!shop.catalog) throw new Error(`could not read the catalog of ${origin}: ${state.record.lastError}`);

  const server = storefront(shop, cfg.mock ? (env.ADMIN_TOKEN ?? "mock-admin") : env.ADMIN_TOKEN);
  await new Promise<void>((ready) => server.listen(cfg.shopPort, ready));
  await state.audit("storefront_published", { origin, storefront: publicOrigin, ownership: method, mode: cfg.mock ? "mock" : "arc-testnet" });

  // The unattended loop: sync stock and prices, retry shop orders, re-score once a day.
  const rescore = async () => {
    const last = state.record.scores.at(-1);
    if (last && Date.now() - Date.parse(last.at) < DAY) return;
    const r = await scoreShop(publicOrigin, fetcher, { mock: cfg.mock });
    state.record.scores.push({ at: r.scoredAt, score: r.score, grade: r.grade });
    await state.save();
    await state.audit("rescored", { storefront: publicOrigin, score: r.score, grade: r.grade });
  };
  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      await shop.sync();
      if (!state.killed()) await rescore();
    } catch (err) {
      state.record.lastError = `loop: ${(err as Error).message}`;
      console.error(`loop: ${(err as Error).stack}`);
    } finally {
      ticking = false;
    }
  };
  await rescore().catch((err: Error) => console.error(`first score failed: ${err.message}`));
  const timer = setInterval(tick, cfg.syncSeconds * 1000);
  return {
    shop,
    server,
    stop: async () => {
      clearInterval(timer);
      await new Promise((done) => server.close(done));
    },
  };
}
