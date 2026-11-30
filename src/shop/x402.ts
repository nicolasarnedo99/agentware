import { createHash } from "node:crypto";
import { isRecord, parseJson } from "../score/util.ts";

// x402 v2, scheme "exact" (EIP-3009) on Arc TESTNET only. eip155:5042 is Arc mainnet: never used here.
export const ARC_TESTNET = "eip155:5042002";
export const ARC_TESTNET_USDC = "0x3600000000000000000000000000000000000000";
export const CIRCLE_FACILITATOR = "https://api.circle.com/v1/facilitator/x402";

export interface Requirement {
  scheme: "exact";
  network: string;
  amount: string; // atomic USDC (6 decimals)
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string }; // USDC's EIP-712 domain on Arc testnet
}

export interface PaymentPayload {
  x402Version: number;
  accepted: Record<string, unknown>;
  payload: { signature: string; authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string } };
  [k: string]: unknown;
}

export function requirement(amount: bigint, payTo: string): Requirement {
  return { scheme: "exact", network: ARC_TESTNET, amount: amount.toString(), asset: ARC_TESTNET_USDC, payTo, maxTimeoutSeconds: 60, extra: { name: "USDC", version: "2" } };
}

export function paymentRequired(url: string, description: string, req: Requirement, error?: string) {
  return { x402Version: 2, ...(error ? { error } : {}), resource: { url, description, mimeType: "application/json" }, accepts: [req] };
}

/** The three x402 headers carry base64 JSON. */
export const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d+$/;

/** Decode a PAYMENT-SIGNATURE header. Null unless it has the exact-EVM shape. */
export function decodePayment(header: string): PaymentPayload | null {
  const p = parseJson(Buffer.from(header, "base64").toString("utf8"));
  if (!isRecord(p) || !isRecord(p.accepted) || !isRecord(p.payload) || !isRecord(p.payload.authorization)) return null;
  const a = p.payload.authorization;
  const ok = typeof p.payload.signature === "string" && ADDRESS.test(String(a.from)) && ADDRESS.test(String(a.to)) && UINT.test(String(a.value)) &&
    UINT.test(String(a.validAfter)) && UINT.test(String(a.validBefore)) && /^0x[0-9a-fA-F]{64}$/.test(String(a.nonce));
  return ok ? (p as unknown as PaymentPayload) : null;
}

/** Our own check before the facilitator sees it: the payment must be for exactly what we asked. */
export function mismatch(p: PaymentPayload, req: Requirement): string | null {
  const acc = p.accepted;
  for (const k of ["scheme", "network", "amount", "asset", "payTo"] as const) {
    if (String(acc[k]).toLowerCase() !== req[k].toLowerCase()) return `accepted.${k} is ${String(acc[k])}, expected ${req[k]}`;
  }
  const a = p.payload.authorization;
  if (a.to.toLowerCase() !== req.payTo.toLowerCase()) return "authorization.to is not the shop's address";
  if (a.value !== req.amount) return `authorization.value is ${a.value}, expected ${req.amount}`;
  return null;
}

export interface VerifyResult { isValid: boolean; invalidReason?: string; payer?: string }
export interface SettleResult { success: boolean; transaction: string; network: string; payer?: string; errorReason?: string }

export interface Facilitator {
  verify(p: PaymentPayload, req: Requirement): Promise<VerifyResult>;
  settle(p: PaymentPayload, req: Requirement): Promise<SettleResult>;
}

/**
 * Local settle stub for mock mode: no chain, no money. It enforces what a real facilitator
 * would (recipient, amount, validity window, single-use nonce) but cannot check the signature,
 * and its "transactions" are hashes of the nonce prefixed 0x6d6f636b ("mock").
 */
export function mockFacilitator(): Facilitator {
  const used = new Set<string>();
  const check = (p: PaymentPayload, req: Requirement): string | null => {
    const a = p.payload.authorization;
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (mismatch(p, req)) return "invalid_payment_requirements";
    if (BigInt(a.validAfter) > now) return "invalid_exact_evm_payload_authorization_valid_after";
    if (BigInt(a.validBefore) <= now) return "invalid_exact_evm_payload_authorization_valid_before";
    if (used.has(a.nonce.toLowerCase())) return "nonce_already_used";
    return null;
  };
  return {
    async verify(p, req) {
      const bad = check(p, req);
      return bad ? { isValid: false, invalidReason: bad, payer: p.payload.authorization.from } : { isValid: true, payer: p.payload.authorization.from };
    },
    async settle(p, req) {
      const a = p.payload.authorization;
      const bad = check(p, req);
      if (bad) return { success: false, errorReason: bad, transaction: "", network: req.network, payer: a.from };
      used.add(a.nonce.toLowerCase());
      return { success: true, transaction: "0x6d6f636b" + createHash("sha256").update(a.nonce).digest("hex").slice(8), network: req.network, payer: a.from };
    },
  };
}

/** Circle's Facilitator Service, Bearer key. NOT yet run: it needs CIRCLE_API_KEY. */
export function circleFacilitator(apiKey: string, base = CIRCLE_FACILITATOR): Facilitator {
  async function call(path: string, p: PaymentPayload, req: Requirement): Promise<Record<string, unknown>> {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ x402Version: 2, paymentPayload: p, paymentRequirements: req }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = parseJson(await res.text());
    if (!res.ok || !isRecord(body)) throw new Error(`facilitator ${path}: HTTP ${res.status} ${JSON.stringify(body ?? "").slice(0, 200)}`);
    return body;
  }
  return {
    async verify(p, req) {
      const b = await call("/verify", p, req);
      return { isValid: b.isValid === true, invalidReason: typeof b.invalidReason === "string" ? b.invalidReason : undefined, payer: typeof b.payer === "string" ? b.payer : undefined };
    },
    async settle(p, req) {
      const b = await call("/settle", p, req);
      // Circle answers 200 with success:false and errorReason "settlement_pending" while a transfer is in flight: not paid yet.
      return { success: b.success === true && typeof b.transaction === "string" && b.transaction !== "", transaction: String(b.transaction ?? ""), network: String(b.network ?? req.network), payer: typeof b.payer === "string" ? b.payer : undefined, errorReason: typeof b.errorReason === "string" ? b.errorReason : undefined };
    },
  };
}
