import type { Check, CheckResult } from "../types.ts";
import { ev, isOk, parseJson, isRecord } from "../util.ts";

// A2A 1.0 (https://a2a-protocol.org/latest/specification/ §4.4.1, §8): card at
// /.well-known/agent-card.json. /.well-known/agent.json is the pre-0.3 path.
const REQUIRED = ["name", "description", "supportedInterfaces", "version", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"] as const;

export const a2aCard: Check = {
  id: "a2a-card",
  group: "trust",
  title: "A2A agent card",
  async run(ctx): Promise<CheckResult> {
    const fix = "Publish an A2A 1.0 agent card at /.well-known/agent-card.json (name, description, supportedInterfaces, version, capabilities, input/output modes, skills).";
    const res = await ctx.get("/.well-known/agent-card.json");
    let card = isOk(res) ? parseJson(res.body) : undefined;
    const evidence = [ev(res, isRecord(card) ? "agent card JSON" : isOk(res) ? "not JSON" : `HTTP ${res.status}`)];
    let legacy = false;
    if (!isRecord(card)) {
      const old = await ctx.get("/.well-known/agent.json");
      card = isOk(old) ? parseJson(old.body) : undefined;
      evidence.push(ev(old, isRecord(card) ? "agent card JSON at the legacy path" : isOk(old) ? "not JSON" : `HTTP ${old.status}`));
      legacy = isRecord(card);
    }
    if (!isRecord(card)) return { status: "fail", detail: "no A2A agent card", evidence, fix };
    const c = card;
    const missing = REQUIRED.filter((k) => c[k] === undefined);
    // 0.3 cards carry a top-level url instead of supportedInterfaces
    const legacyShape = missing.includes("supportedInterfaces") && typeof c.url === "string";
    const skills = Array.isArray(c.skills) ? c.skills.length : 0;
    evidence[evidence.length - 1]!.found += `; ${skills} skills${missing.length ? `, missing ${missing.join(", ")}` : ""}`;
    if (!legacy && missing.length === 0 && skills > 0) return { status: "pass", detail: "A2A 1.0 agent card with skills", evidence };
    const why = legacy ? "card only at the legacy /.well-known/agent.json path" : legacyShape ? "card uses the pre-1.0 shape (url, no supportedInterfaces)" : `card is missing ${missing.join(", ") || "skills"}`;
    return { status: "partial", detail: why, evidence, fix };
  },
};

// ERC-8004 (Draft): the domain link-back is /.well-known/agent-registration.json with
// registrations[] of { agentId, agentRegistry: "eip155:<chainId>:<registry>" }. The registry is
// an ERC-721, so tokenURI(agentId) is the agent's registration file.
export const RPC_URLS: Record<string, string> = {
  "5042002": "https://rpc.testnet.arc.io", // Arc testnet
  "5042": "https://rpc.mainnet.arc.io", // Arc mainnet (read-only here, never paid on)
  "8453": "https://mainnet.base.org",
  "84532": "https://sepolia.base.org",
};

function decodeAbiString(hex: string): string | null {
  const h = hex.replace(/^0x/, "");
  if (h.length < 128) return null;
  const len = Number.parseInt(h.slice(64, 128), 16);
  return Buffer.from(h.slice(128, 128 + len * 2), "hex").toString("utf8");
}

export const erc8004: Check = {
  id: "erc-8004",
  group: "trust",
  title: "ERC-8004 identity",
  async run(ctx): Promise<CheckResult> {
    const fix = "Register the shop's agent in an ERC-8004 Identity Registry and publish /.well-known/agent-registration.json listing its agentRegistry and agentId.";
    const res = await ctx.get("/.well-known/agent-registration.json");
    const doc = isOk(res) ? parseJson(res.body) : undefined;
    if (!isRecord(doc)) return { status: "fail", detail: "no ERC-8004 registration file", evidence: [ev(res, isOk(res) ? "not JSON" : `HTTP ${res.status}`)], fix };
    const regs = (Array.isArray(doc.registrations) ? doc.registrations : []).flatMap((r) => {
      const m = isRecord(r) ? /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(String(r.agentRegistry)) : null;
      const id = isRecord(r) && /^\d+$/.test(String(r.agentId)) ? BigInt(String(r.agentId)) : null;
      return m && id !== null ? [{ chain: m[1]!, registry: m[2]!, id }] : [];
    });
    const evidence = [ev(res, `registration file with ${regs.length} on-chain registrations`)];
    const reg = regs.find((r) => RPC_URLS[r.chain]) ?? regs[0];
    if (!reg) return { status: "partial", detail: "registration file lists no on-chain registration", evidence, fix };
    const rpc = RPC_URLS[reg.chain];
    if (!rpc) return { status: "partial", detail: `registration on eip155:${reg.chain}, a chain this score cannot read yet`, evidence, fix: "Register on a chain with a public RPC (Arc, Base)." };
    // tokenURI(uint256)
    const call = await ctx.post(rpc, { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: reg.registry, data: "0xc87b56dd" + reg.id.toString(16).padStart(64, "0") }, "latest"] });
    const out = parseJson(call.body);
    const uri = isRecord(out) && typeof out.result === "string" ? decodeAbiString(out.result) : null;
    if (uri === null) {
      evidence.push(ev(call, `agent ${reg.id} not found in registry ${reg.registry} on eip155:${reg.chain}`));
      return { status: "partial", detail: "registration file names an agent that is not in the registry", evidence, fix };
    }
    // The link must hold both ways: the on-chain agent's file has to name this domain.
    const host = new URL(ctx.origin).host;
    let agentFile = uri;
    if (/^https?:\/\//.test(uri) && !uri.includes(host)) agentFile = (await ctx.get(uri)).body;
    else if (uri.startsWith("data:")) agentFile = Buffer.from(uri.slice(uri.indexOf(",") + 1), uri.includes(";base64") ? "base64" : "utf8").toString("utf8");
    const pointsBack = agentFile.includes(host);
    evidence.push(ev(call, `agent ${reg.id} on eip155:${reg.chain}, agentURI ${uri.slice(0, 120) || "(empty)"}${pointsBack ? "" : `, which does not name ${host}`}`));
    if (pointsBack) return { status: "pass", detail: `ERC-8004 agent ${reg.id} on eip155:${reg.chain}, linked both ways`, evidence };
    return { status: "partial", detail: "on-chain agent does not point back to this domain", evidence, fix: "Set the agentURI (setAgentURI) to a registration file that lists this domain's endpoints." };
  },
};

const sameSite = (url: unknown, host: string) => {
  if (typeof url !== "string") return false;
  try {
    const h = new URL(url).host.replace(/^www\./, "");
    return h === host || h.endsWith("." + host);
  } catch {
    return false;
  }
};

// Circle's Agent Marketplace discovery API and Stripe Directory search, both keyless.
// CDP Bazaar is not checked: it lists only services settled through Coinbase's facilitator.
export const listings: Check = {
  id: "listings",
  group: "trust",
  title: "Listed where agents look",
  async run(ctx): Promise<CheckResult> {
    const host = new URL(ctx.origin).host.replace(/^www\./, "");
    const circle = await ctx.get(`https://api.circle.com/v2/x402/discovery/resources?query=${encodeURIComponent(host)}`);
    const cData = parseJson(circle.body);
    const inCircle = isRecord(cData) && Array.isArray(cData.items) ? cData.items.filter((i) => isRecord(i) && sameSite(i.resource, host)).length : 0;
    // Stripe's search matches names, not domains: ask for the brand label.
    const stripe = await ctx.get(`https://www.stripe.directory/api/directory/search?query=${encodeURIComponent(host.split(".")[0]!)}`);
    const sData = parseJson(stripe.body);
    const inStripe = isRecord(sData) && Array.isArray(sData.data) ? sData.data.filter((d) => isRecord(d) && sameSite(d.url, host)).length : 0;
    const said = (res: typeof circle, n: number, what: string) => ev(res, isOk(res) ? (n ? `${n} ${what} for ${host}` : `not listed`) : `HTTP ${res.status}`);
    const evidence = [said(circle, inCircle, "x402 resources"), said(stripe, inStripe, "profiles")];
    const where = [inCircle ? "Circle Agent Marketplace" : "", inStripe ? "Stripe Directory" : ""].filter(Boolean);
    if (where.length) return { status: "pass", detail: `listed in ${where.join(" and ")}`, evidence };
    return { status: "fail", detail: "not in Circle's Agent Marketplace or Stripe Directory", evidence, fix: "Apply to Circle's Agent Marketplace (needs an x402 endpoint and an OpenAPI spec) or publish a Stripe profile for Stripe Directory." };
  },
};
