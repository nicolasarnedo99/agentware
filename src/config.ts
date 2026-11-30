// Runtime configuration from the environment. Mock mode is the judges' path:
// fixture shops instead of the network, no keys, no money.

export interface Config {
  mock: boolean;
  timeoutMs: number;
  fixturesDir: string;
  port: number; // score site
  reportsDir: string; // scored reports, git-ignored
  seedDir: string; // committed snapshot of the seed leaderboard
  dataDir: string; // shop state, audit trails, kill flags; git-ignored
  shopPort: number; // agent storefront
  syncSeconds: number; // loop interval
  storefrontOrigin: string; // the agent storefront as buyers and the scorer reach it
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const timeoutMs = Number(env.SCORE_TIMEOUT_MS ?? 10_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`SCORE_TIMEOUT_MS must be a positive number, got "${env.SCORE_TIMEOUT_MS}"`);
  }
  const mock = env.AGENTWARE_MOCK === "1" || env.AGENTWARE_MOCK === "true";
  return {
    mock,
    timeoutMs,
    fixturesDir: env.AGENTWARE_FIXTURES ?? new URL("../fixtures/shops", import.meta.url).pathname,
    port: Number(env.PORT ?? 4300),
    reportsDir: env.AGENTWARE_DATA ?? new URL(`../data/${mock ? "reports-mock" : "reports"}`, import.meta.url).pathname,
    seedDir: new URL("../seed/reports", import.meta.url).pathname,
    dataDir: env.AGENTWARE_STATE ?? new URL(`../data/${mock ? "mock" : "live"}`, import.meta.url).pathname,
    shopPort: Number(env.SHOP_PORT ?? 4310),
    syncSeconds: Number(env.SYNC_SECONDS ?? 300),
    storefrontOrigin: (env.STOREFRONT_ORIGIN ?? `http://localhost:${Number(env.SHOP_PORT ?? 4310)}`).replace(/\/$/, ""),
  };
}
