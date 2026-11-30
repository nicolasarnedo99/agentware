import type { Check, CheckResult, Evidence, FetchResult, ShopContext } from "../types.ts";
import { ev, isOk, parseJson, isRecord } from "../util.ts";

// Discovery manifest: /.well-known/x402 per the open proposal x402-foundation/x402 PR #2979
// ({ x402Version, kind, resources: [url | {url, method, description}] }).
// 402 shape: x402 v2 puts base64 JSON PaymentRequired in the PAYMENT-REQUIRED header;
// v1 puts { x402Version: 1, accepts } in the body.

const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/;

export interface PaymentRequired {
  version: number;
  accepts: Record<string, unknown>[];
}

export function parse402(res: FetchResult): PaymentRequired | null {
  if (res.status !== 402) return null;
  const header = res.headers["payment-required"];
  let pr: unknown;
  if (header) pr = parseJson(Buffer.from(header, "base64").toString("utf8"));
  if (!isRecord(pr) || !Array.isArray(pr.accepts)) pr = parseJson(res.body);
  if (!isRecord(pr) || !Array.isArray(pr.accepts)) return null;
  return { version: typeof pr.x402Version === "number" ? pr.x402Version : 0, accepts: pr.accepts.filter(isRecord) };
}

function resourceUrls(manifest: Record<string, unknown>): { url: string; method: string }[] {
  if (!Array.isArray(manifest.resources)) return [];
  return manifest.resources.flatMap((r) => {
    if (typeof r === "string") return [{ url: r, method: "GET" }];
    if (isRecord(r)) {
      const url = typeof r.url === "string" ? r.url : typeof r.resource === "string" ? r.resource : null;
      return url ? [{ url, method: typeof r.method === "string" ? r.method.toUpperCase() : "GET" }] : [];
    }
    return [];
  });
}

export const x402: Check = {
  id: "x402",
  group: "buy",
  title: "x402 payments",
  async run(ctx): Promise<CheckResult> {
    const fix = "Publish /.well-known/x402 listing payable routes, and have each answer HTTP 402 with x402 v2 payment requirements (CAIP-2 networks).";
    const res = await ctx.get("/.well-known/x402");
    const manifest = isOk(res) ? parseJson(res.body) : undefined;
    if (!isRecord(manifest) || typeof manifest.x402Version !== "number") {
      return { status: "fail", detail: "no x402 discovery manifest", evidence: [ev(res, isOk(res) ? "not an x402 manifest" : `HTTP ${res.status}`)], fix };
    }
    const resources = resourceUrls(manifest);
    const evidence = [ev(res, `x402 manifest v${manifest.x402Version}, ${resources.length} resources`)];
    // Read-only scorer: probe only GET routes. An unpaid request must answer 402 before any side effect.
    const probe = resources.find((r) => r.method === "GET");
    if (!probe) {
      return { status: "partial", detail: resources.length ? "manifest lists only non-GET routes; not probed (read-only)" : "manifest lists no resources", evidence, fix };
    }
    const target = new URL(probe.url, ctx.origin).href;
    const pres = await ctx.get(target);
    const pr = parse402(pres);
    if (!pr || pr.accepts.length === 0) {
      evidence.push(ev(pres, pres.status === 402 ? "402 without readable payment requirements" : `HTTP ${pres.status}, expected 402`));
      return { status: "partial", detail: "manifest found but the payable route does not answer a valid 402", evidence, fix };
    }
    const networks = pr.accepts.map((a) => String(a.network ?? ""));
    const bad = networks.filter((n) => !CAIP2.test(n));
    evidence.push(ev(pres, `402 x402 v${pr.version}, networks ${networks.join(", ")}`));
    if (bad.length) {
      return { status: "partial", detail: `402 uses non-CAIP-2 networks (${bad.join(", ")})`, evidence, fix: "Move to x402 v2: CAIP-2 network ids such as eip155:5042002." };
    }
    return { status: "pass", detail: "x402 manifest and a valid 402 on a payable route", evidence };
  },
};

// UCP (https://ucp.dev): profile at /.well-known/ucp. Shopify serves one on every store,
// with card checkout (Shop Pay) over an MCP endpoint at /api/ucp/mcp.
function ucpProfile(body: string): Record<string, unknown> | null {
  const doc = parseJson(body);
  return isRecord(doc) && isRecord(doc.ucp) ? doc.ucp : null;
}

export const ucp: Check = {
  id: "ucp",
  group: "buy",
  title: "UCP checkout",
  async run(ctx): Promise<CheckResult> {
    const fix = "Publish a UCP profile at /.well-known/ucp (ucp.dev) with the dev.ucp.shopping.checkout capability. Shopify stores get one by default.";
    const res = await ctx.get("/.well-known/ucp");
    const profile = isOk(res) ? ucpProfile(res.body) : null;
    if (!profile) return { status: "fail", detail: "no UCP profile", evidence: [ev(res, isOk(res) ? "not a UCP profile" : `HTTP ${res.status}`)], fix };
    const caps = isRecord(profile.capabilities) ? Object.keys(profile.capabilities) : [];
    const evidence = [ev(res, `UCP ${String(profile.version ?? "?")}, ${caps.length} capabilities`)];
    if (caps.includes("dev.ucp.shopping.checkout")) return { status: "pass", detail: "UCP profile with checkout: an agent can pay by card", evidence };
    return { status: "partial", detail: "UCP profile without a checkout capability", evidence, fix };
  },
};

/** MCP endpoints a shop advertises: its ERC-8004 registration file, UCP services, llms.txt. */
async function mcpEndpoints(ctx: ShopContext): Promise<{ url: string; from: FetchResult }[]> {
  const out: { url: string; from: FetchResult }[] = [];
  const add = (url: unknown, from: FetchResult) => {
    if (typeof url === "string" && /^https?:\/\//.test(url) && !out.some((o) => o.url === url)) out.push({ url, from });
  };
  const regRes = await ctx.get("/.well-known/agent-registration.json");
  const reg = isOk(regRes) ? parseJson(regRes.body) : undefined;
  if (isRecord(reg) && Array.isArray(reg.services)) {
    for (const s of reg.services) if (isRecord(s) && typeof s.name === "string" && /^mcp$/i.test(s.name)) add(s.endpoint, regRes);
  }
  const ucpRes = await ctx.get("/.well-known/ucp");
  const profile = isOk(ucpRes) ? ucpProfile(ucpRes.body) : null;
  if (profile && isRecord(profile.services)) {
    for (const s of Object.values(profile.services).flat()) if (isRecord(s) && s.transport === "mcp") add(s.endpoint, ucpRes);
  }
  const llms = await ctx.get("/llms.txt");
  if (isOk(llms)) for (const m of llms.body.matchAll(/https?:\/\/[^\s)>"'`]*\/mcp\b[^\s)>"'`]*/gi)) add(m[0], llms);
  return out;
}

/** A JSON-RPC result from a plain JSON body or the first SSE data line (Streamable HTTP). */
function rpcResult(res: FetchResult): unknown {
  const data = /^data:\s*(\{.*)$/m.exec(res.body)?.[1];
  const msg = parseJson(res.body.trimStart().startsWith("{") ? res.body : (data ?? ""));
  return isRecord(msg) ? msg.result : undefined;
}

export const mcp: Check = {
  id: "mcp",
  group: "buy",
  title: "MCP server",
  async run(ctx): Promise<CheckResult> {
    const fix = "Run an MCP server (Streamable HTTP) with catalog and order tools, and advertise it in /.well-known/ucp, the ERC-8004 registration or llms.txt.";
    const endpoints = (await mcpEndpoints(ctx)).slice(0, 3);
    if (endpoints.length === 0) return { status: "fail", detail: "no MCP server advertised", evidence: [], fix };
    const evidence: Evidence[] = [];
    let tools: string[] = [];
    // The first advertised endpoint that lists tools is enough.
    for (const ep of endpoints) {
      evidence.push(ev(ep.from, `advertises MCP endpoint ${ep.url}`));
      const res = await ctx.post(ep.url, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      const result = rpcResult(res);
      tools = isRecord(result) && Array.isArray(result.tools) ? result.tools.flatMap((t) => (isRecord(t) && typeof t.name === "string" ? [t.name] : [])) : [];
      evidence.push(ev(res, tools.length ? `${tools.length} tools: ${tools.slice(0, 8).join(", ")}${tools.length > 8 ? ", …" : ""}` : isOk(res) ? "no tools in the tools/list answer" : `HTTP ${res.status}`));
      if (tools.length) break;
    }
    if (tools.length === 0) return { status: "partial", detail: "MCP endpoint advertised but tools/list returned no tools", evidence, fix: "Answer tools/list on the advertised MCP endpoint without a prior session." };
    return { status: "pass", detail: `MCP server answers tools/list with ${tools.length} tools`, evidence };
  },
};
