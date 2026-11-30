import { resolveTxt } from "node:dns/promises";
import type { Fetcher } from "../score/fetcher.ts";
import { isOk } from "../score/util.ts";
import type { ShopAdmin } from "./shopify.ts";
import type { ShopState } from "./state.ts";

export const VERIFY_PATH = "/.well-known/agent-commerce-verification";
export const VERIFY_TXT = "agent-commerce-verification=";

export interface OwnershipProbes {
  fetcher: Fetcher;
  txt?: (host: string) => Promise<string[][]>;
  admin?: ShopAdmin; // the owner's own Shopify credential, if they gave one
}

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

/**
 * Prove the shop is the claimant's, one of three ways:
 * a file at VERIFY_PATH holding our code, a DNS TXT record with it, or an Admin API
 * credential that the shop's own Shopify says controls this domain.
 * Returns the method that held, or null. Nothing is published before this passes.
 */
export async function verifyOwnership(state: ShopState, probes: OwnershipProbes): Promise<string | null> {
  if (state.record.verified) return state.record.verified.method;
  const { origin, code } = state.record;
  const host = new URL(origin).hostname;
  const tried: Record<string, string> = {};
  let method: string | null = null;

  const file = await probes.fetcher(origin + VERIFY_PATH);
  tried.file = isOk(file) ? (file.body.trim() === code ? "code matches" : "wrong content") : `HTTP ${file.status}`;
  if (tried.file === "code matches") method = "file";

  if (!method) {
    const records = await (probes.txt ?? resolveTxt)(host).catch((err: Error) => (tried.dns = err.message, [] as string[][]));
    const found = records.map((r) => r.join("")).includes(VERIFY_TXT + code);
    tried.dns ??= found ? "code matches" : "no matching TXT record";
    if (found) method = "dns";
  }

  if (!method && probes.admin) {
    const domains = await probes.admin.domains().catch((err: Error) => (tried.shopify = err.message, [] as string[]));
    const found = domains.map(bare).includes(bare(host));
    tried.shopify ??= found ? "credential controls this domain" : `credential controls ${domains.join(", ") || "nothing"}, not ${host}`;
    if (found) method = "shopify";
  }

  await state.audit(method ? "ownership_verified" : "ownership_refused", { origin, method, tried });
  if (method) {
    state.record.verified = { method, at: new Date().toISOString() };
    await state.save();
  }
  return method;
}

/** The guardrail every publishing path goes through. */
export function requireOwned(state: ShopState): void {
  if (!state.record.verified) throw new Error(`ownership of ${state.record.origin} is not proven: nothing is published or sold for it`);
}

export function ownershipInstructions(state: ShopState): string {
  const { origin, code } = state.record;
  return [
    `Prove ${origin} is yours, any one of:`,
    `  1. serve this exact text at ${origin}${VERIFY_PATH}:  ${code}`,
    `  2. add a DNS TXT record on ${new URL(origin).hostname}:  ${VERIFY_TXT}${code}`,
    `  3. Shopify: set SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_TOKEN for this store in .env`,
  ].join("\n");
}
