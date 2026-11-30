import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { fixtureFetcher, httpFetcher, isPrivateAddress, type Fetcher, type FetchResult } from "../src/score/fetcher.ts";
import { CHECKS, scoreShop, normaliseOrigin, grade } from "../src/score/engine.ts";
import { parseRobots, isAllowed } from "../src/score/checks/find.ts";
import type { Report } from "../src/score/types.ts";

const FIXTURES = fileURLToPath(new URL("../fixtures/shops", import.meta.url));
const mock = fixtureFetcher(FIXTURES);
const byId = (r: Report, id: string) => r.checks.find((c) => c.id === id)!;

/** Inline fetcher for edge cases: path -> partial response, everything else 404. */
function inline(routes: Record<string, Partial<FetchResult>>): Fetcher {
  return async (url, postJson) => {
    const u = new URL(url);
    const r = postJson !== undefined ? routes[`POST ${u.pathname}`] : (routes[u.pathname + u.search] ?? routes[u.pathname]);
    return { url, finalUrl: url, status: 404, headers: {}, body: "", ...r } as FetchResult;
  };
}

describe("fixture shops", () => {
  it("grades a typical Shopify shop with nothing agent-specific F, even with good SEO basics", async () => {
    const r = await scoreShop("bare-shop.test", mock, { mock: true });
    expect(r.score).toBeLessThan(40);
    expect(r.grade).toBe("F");
    expect(byId(r, "ai-crawlers").status).toBe("partial"); // GPTBot blocked
    expect(byId(r, "ai-crawlers").fix).toContain("GPTBot");
    expect(byId(r, "llms-txt").status).toBe("fail"); // HTML 200 is not an llms.txt
    expect(byId(r, "structured-data").status).toBe("partial"); // no availability
    expect(byId(r, "sitemap").status).toBe("pass"); // Shopify sitemap_products_1.xml child
    expect(byId(r, "catalog").status).toBe("pass");
    expect(byId(r, "x402").status).toBe("fail");
    expect(byId(r, "a2a-card").status).toBe("fail");
  });

  it("gives a Shopify store credit for UCP card checkout, and nothing for USDC, identity or listings", async () => {
    const r = await scoreShop("dev-store.test", mock, { mock: true });
    expect(byId(r, "ucp").status).toBe("pass");
    expect(byId(r, "mcp").status).toBe("pass"); // Shopify's /api/ucp/mcp, found through the UCP profile
    for (const id of ["x402", "a2a-card", "erc-8004", "listings"]) expect(byId(r, id).status, id).toBe("fail");
    expect(r.score).toBe(68);
    expect(r.grade).toBe("C");
  });

  it("scores a fully agent-ready shop 100/A, every check passing with evidence", async () => {
    const r = await scoreShop("https://agent-ready.test/some/page", mock, { mock: true });
    expect(r.origin).toBe("https://agent-ready.test");
    expect(r.score).toBe(100);
    expect(r.grade).toBe("A");
    for (const c of r.checks) {
      expect(c.status, c.id).toBe("pass");
      expect(c.evidence.length, c.id).toBeGreaterThan(0);
      expect(c.fix, c.id).toBeUndefined();
    }
  });

  it("fails readable pages behind a bot wall", async () => {
    const r = await scoreShop("walled-shop.test", mock, { mock: true });
    expect(byId(r, "readable-pages").status).toBe("fail");
    expect(byId(r, "readable-pages").detail).toMatch(/Cloudflare/);
  });

  it("refuses an unknown host in mock mode instead of scoring nothing", async () => {
    await expect(scoreShop("nope.test", mock)).rejects.toThrow(/no fixture shop/);
  });

  it("report weights add up to 100 and each failing check carries a fix", async () => {
    const r = await scoreShop("bare-shop.test", mock);
    expect(r.checks).toHaveLength(12);
    expect(r.checks.reduce((a, c) => a + c.max, 0)).toBeCloseTo(100, 1);
    for (const c of r.checks.filter((c) => c.status !== "pass")) expect(c.fix, c.id).toBeTruthy();
  });
});

describe("robots.txt", () => {
  const txt = "User-agent: *\nDisallow: /\nAllow: /products/\n\nUser-agent: ClaudeBot\nUser-agent: GPTBot\nDisallow:\n";
  const groups = parseRobots(txt);
  it("uses the bot's own group over *, and an empty Disallow allows everything", () => {
    expect(isAllowed(groups, "ClaudeBot", "/")).toBe(true);
    expect(isAllowed(groups, "GPTBot", "/anything")).toBe(true);
  });
  it("applies the longest matching rule within *", () => {
    expect(isAllowed(groups, "PerplexityBot", "/")).toBe(false);
    expect(isAllowed(groups, "PerplexityBot", "/products/tee")).toBe(true);
  });
  it("fails when every AI crawler is blocked", async () => {
    const r = await scoreShop("x.test", inline({ "/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /\n" } }));
    expect(byId(r, "ai-crawlers").status).toBe("fail");
  });
});

describe("x402", () => {
  const manifest = { status: 200, body: JSON.stringify({ x402Version: 2, kind: "resource-server", resources: ["https://x.test/pay"] }) };
  it("is partial for a v1 402 with network names instead of CAIP-2", async () => {
    const v1 = { x402Version: 1, accepts: [{ scheme: "exact", network: "base-sepolia", maxAmountRequired: "1" }] };
    const r = await scoreShop("x.test", inline({ "/.well-known/x402": manifest, "/pay": { status: 402, body: JSON.stringify(v1) } }));
    expect(byId(r, "x402").status).toBe("partial");
    expect(byId(r, "x402").detail).toMatch(/base-sepolia/);
  });
  it("is partial when the listed route does not answer 402", async () => {
    const r = await scoreShop("x.test", inline({ "/.well-known/x402": manifest, "/pay": { status: 200, body: "ok" } }));
    expect(byId(r, "x402").status).toBe("partial");
  });
  it("never probes non-GET routes (read-only)", async () => {
    const seen: string[] = [];
    const base = inline({ "/.well-known/x402": { status: 200, body: JSON.stringify({ x402Version: 2, resources: [{ url: "https://x.test/orders", method: "POST" }] }) } });
    const spy: Fetcher = (u) => (seen.push(new URL(u).pathname), base(u));
    const r = await scoreShop("x.test", spy, { checks: CHECKS.filter((c) => c.id === "x402") });
    expect(byId(r, "x402").status).toBe("partial");
    expect(seen).not.toContain("/orders");
  });
});

describe("A2A card", () => {
  it("is partial for a card only at the legacy /.well-known/agent.json path", async () => {
    const card = { name: "a", description: "b", url: "https://x.test/a2a", version: "1", capabilities: {}, defaultInputModes: [], defaultOutputModes: [], skills: [{ id: "s" }] };
    const r = await scoreShop("x.test", inline({ "/.well-known/agent.json": { status: 200, body: JSON.stringify(card) } }));
    expect(byId(r, "a2a-card").status).toBe("partial");
    expect(byId(r, "a2a-card").detail).toMatch(/legacy/);
  });
});

describe("MCP server", () => {
  const ucp = { status: 200, body: JSON.stringify({ ucp: { version: "1", services: { "dev.ucp.shopping": [{ transport: "mcp", endpoint: "https://x.test/api/ucp/mcp" }] }, capabilities: {} } }) };
  it("is partial when the advertised endpoint lists no tools, and UCP without checkout is partial too", async () => {
    const r = await scoreShop("x.test", inline({ "/.well-known/ucp": ucp, "POST /api/ucp/mcp": { status: 401, body: "" } }));
    expect(byId(r, "mcp").status).toBe("partial");
    expect(byId(r, "ucp").status).toBe("partial");
  });
  it("reads tools/list from an SSE answer, on an endpoint found in llms.txt", async () => {
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "place_order" }] } })}\n\n`;
    const r = await scoreShop("x.test", inline({ "/llms.txt": { status: 200, body: "# Shop\n\nMCP: https://x.test/mcp\n" }, "POST /mcp": { status: 200, body: sse } }));
    expect(byId(r, "mcp").status).toBe("pass");
    expect(byId(r, "mcp").evidence.at(-1)!.found).toContain("place_order");
  });
});

describe("ERC-8004", () => {
  const abiString = (s: string) => "0x" + (32).toString(16).padStart(64, "0") + s.length.toString(16).padStart(64, "0") + Buffer.from(s).toString("hex").padEnd(128, "0");
  const file = (chain: number) => ({ status: 200, body: JSON.stringify({ registrations: [{ agentId: 7, agentRegistry: `eip155:${chain}:0x8004A818BFB912233c491871b3d84c89A494BD9e` }] }) });
  const run = (rpc: unknown, chain = 5042002) => scoreShop("x.test", inline({ "/.well-known/agent-registration.json": file(chain), "POST /": { status: 200, body: JSON.stringify(rpc) } }));
  it("passes only when the registry entry points back at the domain", async () => {
    expect(byId(await run({ result: abiString("https://x.test/.well-known/agent-registration.json") }), "erc-8004").status).toBe("pass");
  });
  it("is partial when the file names someone else's agent: a claim the chain does not back", async () => {
    const r = await run({ result: abiString("https://other.example/agent.json") });
    expect(byId(r, "erc-8004").status).toBe("partial");
    expect(byId(r, "erc-8004").detail).toMatch(/does not point back/);
  });
  it("is partial when the agent id is not in the registry (the call reverts)", async () => {
    expect(byId(await run({ error: { code: 3, message: "execution reverted" } }), "erc-8004").detail).toMatch(/not in the registry/);
  });
  it("is partial on a chain it has no RPC for, and fails without a file", async () => {
    expect(byId(await run({}, 999), "erc-8004").status).toBe("partial");
    expect(byId(await scoreShop("x.test", inline({})), "erc-8004").status).toBe("fail");
  });
});

describe("listings", () => {
  const stripe = (url: string) => ({ "/api/directory/search": { status: 200, body: JSON.stringify({ data: [{ url }] }) } });
  it("passes for a Stripe Directory profile on the shop's own domain", async () => {
    expect(byId(await scoreShop("www.x.test", inline(stripe("https://x.test/"))), "listings").status).toBe("pass");
  });
  it("ignores a same-name profile on another domain", async () => {
    expect(byId(await scoreShop("x.test", inline(stripe("https://x.example/"))), "listings").status).toBe("fail");
  });
});

describe("fetcher guard", () => {
  it("treats loopback, private, link-local and Tailscale ranges as private", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.126.217.92", "0.0.0.0", "::1", "fd7a:115c::1", "::ffff:10.0.0.1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("refuses to fetch a private address unless told to", async () => {
    const res = await httpFetcher(1000)("http://127.0.0.1:9/");
    expect(res.status).toBe(0);
    expect(res.error).toMatch(/blocked private address/);
  });
  it("lets a trusted host through, and only that host", async () => {
    const f = httpFetcher(500, { trustedHosts: ["127.0.0.1:9"] });
    expect((await f("http://127.0.0.1:9/")).error).not.toMatch(/blocked/); // refused by the OS, not by the guard
    expect((await f("http://127.0.0.1:10/")).error).toMatch(/blocked private address/);
  });
});

describe("llms.txt", () => {
  const run = (body: string) => scoreShop("x.test", inline({ "/llms.txt": { status: 200, headers: { "content-type": "text/plain" }, body } }));
  it("passes when it points agents at product paths in code spans (Shopify default)", async () => {
    const r = await run("# Shop\n\n- Read product pages at `/products/{handle}`.\n");
    expect(byId(r, "llms-txt").status).toBe("pass");
  });
  it("is partial when it names no products, collections or feed", async () => {
    const r = await run("# Shop\n\nSee our [privacy policy](https://x.test/policies/privacy).\n");
    expect(byId(r, "llms-txt").status).toBe("partial");
  });
});

describe("pages and structured data", () => {
  const catalog = { status: 200, body: JSON.stringify({ products: [{ handle: "p", variants: [{ price: "1", available: true }] }] }) };
  it("fails a product page that is empty without JavaScript", async () => {
    const r = await scoreShop("x.test", inline({ "/products.json": catalog, "/products/p": { status: 200, body: "<html><div id=root></div><script>render()</script></html>" } }));
    expect(byId(r, "readable-pages").status).toBe("fail");
    expect(byId(r, "structured-data").status).toBe("fail");
  });
  it("is partial for a catalog without stock per variant", async () => {
    const r = await scoreShop("x.test", inline({ "/products.json": { status: 200, body: JSON.stringify({ products: [{ handle: "p", variants: [{ price: "1" }] }] }) } }));
    expect(byId(r, "catalog").status).toBe("partial");
  });
});

describe("helpers", () => {
  it("normalises bare domains and paths to an https origin", () => {
    expect(normaliseOrigin("Shop.example.com/products/x?y=1")).toBe("https://shop.example.com");
    expect(normaliseOrigin("http://a.test:8080/")).toBe("http://a.test:8080");
  });
  it("grades at the boundaries", () => {
    expect([grade(90), grade(89), grade(75), grade(60), grade(40), grade(39)]).toEqual(["A", "B", "B", "C", "D", "F"]);
  });
});
