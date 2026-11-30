import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface FetchResult {
  url: string; // requested URL
  finalUrl: string; // after redirects
  status: number; // 0 = network error or timeout
  headers: Record<string, string>;
  body: string;
  error?: string;
}

/** GET by default. With `postJson` it POSTs that JSON: only read-only JSON-RPC (MCP tools/list, eth_call). */
export type Fetcher = (url: string, postJson?: unknown) => Promise<FetchResult>;

const USER_AGENT = "Mozilla/5.0 (compatible; AgentCommerceScore/0.1; read-only)";
const MAX_BODY_BYTES = 5 * 1024 * 1024;

const isLoopback = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";

/** True for loopback, private, link-local, CGNAT (Tailscale) and unspecified addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
    return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
  }
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

// The score fetches whatever URL a visitor pastes, and URLs found in those pages: never let that reach our own network.
// shortcut: resolves, checks, then fetch resolves again (DNS-rebinding window); pin the socket lookup if this serves untrusted traffic at scale.
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`blocked scheme ${url.protocol}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  const bad = addrs.find((a) => isPrivateAddress(a.address));
  if (bad) throw new Error(`blocked private address ${bad.address}`);
}

/**
 * Real network fetcher: generic User-Agent, timeout, body capped. Redirects are followed
 * by hand (max 5) so every hop is checked against private addresses, unless allowPrivate.
 * trustedHosts (host:port) skip the check: our own storefront, which may resolve to this machine.
 */
export function httpFetcher(timeoutMs: number, opts: { allowPrivate?: boolean; trustedHosts?: string[] } = {}): Fetcher {
  return async (url, postJson) => {
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      const post = postJson !== undefined;
      let target = new URL(url);
      for (let hop = 0; ; hop++) {
        if (!opts.allowPrivate && !opts.trustedHosts?.includes(target.host)) await assertPublic(target);
        const res = await fetch(target, {
          method: post ? "POST" : "GET",
          headers: { "user-agent": USER_AGENT, accept: post ? "application/json, text/event-stream" : "*/*", ...(post ? { "content-type": "application/json" } : {}) },
          body: post ? JSON.stringify(postJson) : undefined,
          redirect: "manual",
          signal,
        });
        const location = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && location && hop < 5) {
          await res.body?.cancel().catch(() => {});
          target = new URL(location, target);
          continue;
        }
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => (headers[k] = v));
        return { url, finalUrl: target.href, status: res.status, headers, body: await readCapped(res) };
      }
    } catch (err) {
      return { url, finalUrl: url, status: 0, headers: {}, body: "", error: (err as Error).message };
    }
  };
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_BODY_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).toString("utf8").slice(0, MAX_BODY_BYTES);
}

interface FixtureRoute {
  file?: string;
  body?: string;
  status?: number;
  headers?: Record<string, string>;
}

/**
 * Mock-mode fetcher: serves fixtures/shops/<host>/routes.json, a map of
 * path (with or without query) to a file or inline body; a POST looks up "POST <path>".
 * Unknown paths are 404. An unknown host is an error, so a mock run never silently
 * scores nothing. Loopback hosts go to the real network: that is the local demo shop.
 */
export function fixtureFetcher(fixturesDir: string, timeoutMs = 10_000): Fetcher {
  const manifests = new Map<string, Record<string, FixtureRoute>>();
  const local = httpFetcher(timeoutMs, { allowPrivate: true });
  return async (url, postJson) => {
    const u = new URL(url);
    if (isLoopback(u.hostname)) return local(url, postJson);
    const dir = join(fixturesDir, u.host);
    let routes = manifests.get(u.host);
    if (!routes) {
      try {
        routes = JSON.parse(await readFile(join(dir, "routes.json"), "utf8")) as Record<string, FixtureRoute>;
      } catch {
        throw new Error(`mock mode: no fixture shop for host "${u.host}" in ${fixturesDir}`);
      }
      manifests.set(u.host, routes);
    }
    const route = postJson !== undefined ? routes[`POST ${u.pathname}`] : (routes[u.pathname + u.search] ?? routes[u.pathname]);
    if (!route) return { url, finalUrl: url, status: 404, headers: { "content-type": "text/html" }, body: "<html>Not found</html>" };
    const body = route.body ?? (route.file ? await readFile(join(dir, route.file), "utf8") : "");
    return { url, finalUrl: url, status: route.status ?? 200, headers: route.headers ?? {}, body };
  };
}

/** Memoise by URL, so checks that need the same page share one request per run. */
export function memoize(fetcher: Fetcher): Fetcher {
  const cache = new Map<string, Promise<FetchResult>>();
  return (url, postJson) => {
    const key = postJson === undefined ? url : `${url} ${JSON.stringify(postJson)}`;
    let p = cache.get(key);
    if (!p) {
      p = fetcher(url, postJson);
      cache.set(key, p);
    }
    return p;
  };
}
