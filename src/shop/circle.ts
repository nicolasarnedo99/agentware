import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRecord, parseJson } from "../score/util.ts";
import { fromAtomic } from "./catalog.ts";
import type { Wallet } from "./refunds.ts";
import { stableUuid } from "./state.ts";
import { ARC_TESTNET_USDC } from "./x402.ts";

const run = promisify(execFile);
const CIRCLE_CHAIN = "ARC-TESTNET"; // never "ARC": that is mainnet
export const ARC_TESTNET_RPC = "https://rpc.testnet.arc.io";

/**
 * The shop's Circle agent wallet, driven through the Circle CLI on this machine
 * (`circle wallet login` done by the owner; the session lives in the CLI's own store).
 * Sends USDC on Arc testnet only. NOT yet run: it needs the owner's login.
 */
export function circleCliWallet(from: string): Wallet {
  return {
    async send(to, amount, memo) {
      const args = ["wallet", "transfer", to, "--amount", fromAtomic(amount), "--token", ARC_TESTNET_USDC, "--address", from, "--chain", CIRCLE_CHAIN, "--idempotency-key", stableUuid(memo), "--output", "json"];
      const { stdout } = await run("circle", args, { timeout: 90_000 }); // rejects on a non-zero exit, so a failed transfer is never recorded as paid
      const out = parseJson(stdout);
      const id = isRecord(out) ? (out.txHash ?? out.transactionHash ?? out.hash ?? out.id ?? out.transactionId) : undefined;
      return typeof id === "string" && id ? id : stdout.trim().slice(0, 200);
    },
  };
}

/**
 * ERC-8004 agent ids minted to `owner`: Transfer(0x0, owner, tokenId) logs of the registry (an ERC-721).
 * The public RPC caps a log query at about 10,000 blocks (~75 minutes), so this walks back
 * window by window, about a day at most, and stops at the first window with a hit. Read-only.
 */
export async function findAgentIds(owner: string | null, registry: string, rpc = ARC_TESTNET_RPC, windows = 24): Promise<string[]> {
  const call = async (method: string, params: unknown[]) => {
    const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
    const body = (await res.json()) as { result?: unknown; error?: { message: string } };
    if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message ?? `HTTP ${res.status}`}`);
    return body.result;
  };
  const hex = (n: number) => "0x" + Math.max(0, n).toString(16);
  const pad = (a: string) => "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const SPAN = 9000;
  let to = Number.parseInt((await call("eth_blockNumber", [])) as string, 16);
  for (let i = 0; i < windows && to > 0; i++, to -= SPAN + 1) {
    const logs = (await call("eth_getLogs", [{
      address: registry,
      fromBlock: hex(to - SPAN),
      toBlock: hex(to),
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", pad("0x0"), owner ? pad(owner) : null],
    }])) as { topics: string[] }[];
    if (logs.length) return logs.map((l) => BigInt(l.topics[3]!).toString());
    await new Promise((r) => setTimeout(r, 400)); // the public RPC rate-limits bursts
  }
  return [];
}
