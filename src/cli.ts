#!/usr/bin/env -S npx tsx
import { readFile } from "node:fs/promises";
import { loadConfig } from "./config.ts";
import { fixtureFetcher, httpFetcher } from "./score/fetcher.ts";
import { scoreShop } from "./score/engine.ts";
import { formatReport } from "./score/format.ts";
import { saveReport } from "./score/store.ts";
import { scoreSite } from "./web/server.ts";
import { runShop } from "./shop/run.ts";
import { demo } from "./demo.ts";
import { findAgentIds } from "./shop/circle.ts";
import { ERC8004_REGISTRY_ARC_TESTNET } from "./shop/storefront.ts";

const USAGE = `usage:
  agentware score <url> [--json]   score one shop, read-only
  agentware seed [file]            score every shop in seed/brands.txt into seed/reports (read-only)
  agentware serve                  score site: paste form, leaderboard, report pages
  agentware shop <url>             prove ownership of a shop, publish its agent storefront, run the loop
  agentware demo [--once]          everything above in mock mode, with three test buyer agents
  agentware agent-id [address]     ERC-8004 agent ids recently registered to an address on Arc testnet`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    process.loadEnvFile(); // .env, if there is one
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (cmd === "demo") process.env.AGENTWARE_MOCK = "1"; // the demo never touches the network or money
  const cfg = loadConfig();
  const fetcher = cfg.mock ? fixtureFetcher(cfg.fixturesDir, cfg.timeoutMs) : httpFetcher(cfg.timeoutMs, { trustedHosts: [new URL(cfg.storefrontOrigin).host] });
  const arg = rest.find((a) => !a.startsWith("--"));

  if (cmd === "score" && arg) {
    const report = await scoreShop(arg, fetcher, { mock: cfg.mock });
    console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
    return 0;
  }
  if (cmd === "seed") {
    if (cfg.mock) throw new Error("seed scores real shops: run it without AGENTWARE_MOCK");
    const brands = (await readFile(arg ?? "seed/brands.txt", "utf8")).split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
    for (const brand of brands) {
      const report = await scoreShop(brand, fetcher);
      await saveReport(cfg.seedDir, report);
      console.log(`${String(report.score).padStart(3)} ${report.grade}  ${report.origin}`);
    }
    return 0;
  }
  if (cmd === "serve") {
    scoreSite(cfg, fetcher).listen(cfg.port, () => console.log(`score site${cfg.mock ? " (mock)" : ""}: http://localhost:${cfg.port}`));
    return await new Promise<number>(() => {}); // runs until killed
  }
  if (cmd === "shop" && arg) {
    const { shop } = await runShop(cfg, fetcher, arg);
    scoreSite(cfg, fetcher).listen(cfg.port);
    console.log(`agent storefront${cfg.mock ? " (mock)" : ""} for ${shop.state.record.origin}: ${shop.cfg.publicOrigin}  ·  status: ${shop.cfg.publicOrigin}/status  ·  score site: http://localhost:${cfg.port}`);
    return await new Promise<number>(() => {});
  }
  if (cmd === "agent-id") {
    const owner = arg ?? process.env.ARC_PAYOUT_ADDRESS;
    if (!owner || !/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new Error("give an address, or set ARC_PAYOUT_ADDRESS");
    const ids = await findAgentIds(owner, ERC8004_REGISTRY_ARC_TESTNET);
    console.log(ids.length ? `ERC8004_AGENT_ID=${ids.at(-1)}${ids.length > 1 ? `   (all: ${ids.join(", ")})` : ""}` : `no agent registered to ${owner} in about the last day`);
    return 0;
  }
  if (cmd === "demo") return demo(cfg, { once: rest.includes("--once"), traces: rest.includes("--traces") ? "traces" : undefined });
  console.error(USAGE);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`error: ${(err as Error).message}`);
    process.exit(1);
  },
);
