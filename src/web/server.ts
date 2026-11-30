import { createServer, type Server } from "node:http";
import type { Config } from "../config.ts";
import type { Fetcher } from "../score/fetcher.ts";
import type { Report } from "../score/types.ts";
import { normaliseOrigin, scoreShop } from "../score/engine.ts";
import { listReports, loadReport, saveReport } from "../score/store.ts";
import { homePage, reportPage } from "./pages.ts";

const FRESH_MS = 6 * 60 * 60 * 1000; // a cached report is served for 6 hours
const MIN_RESCORE_MS = 60 * 1000; // "score again" at most once a minute per shop
const MAX_RUNNING = 4; // each run makes ~15 outbound requests

/** The score site: paste form, leaderboard, a page and a JSON report per shop. */
export function scoreSite(cfg: Config, fetcher: Fetcher): Server {
  const running = new Map<string, Promise<Report>>();

  function toOrigin(input: string): string {
    const origin = normaliseOrigin(input.trim());
    const { hostname } = new URL(origin);
    // real mode scores public shops and our own storefront; mock mode knows fixture hosts and the local demo storefront
    if (!cfg.mock && origin !== cfg.storefrontOrigin && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(hostname)) throw new Error(`"${hostname}" is not a public shop domain`);
    return origin;
  }

  async function report(origin: string, fresh: boolean): Promise<Report> {
    const cached = await loadReport(cfg.reportsDir, origin);
    const age = cached ? Date.now() - Date.parse(cached.scoredAt) : Infinity;
    if (cached && age < (fresh ? MIN_RESCORE_MS : FRESH_MS)) return cached;
    let run = running.get(origin);
    if (!run) {
      if (running.size >= MAX_RUNNING) throw Object.assign(new Error("Busy scoring other shops. Try again in a minute."), { status: 429 });
      run = scoreShop(origin, fetcher, { mock: cfg.mock }).finally(() => running.delete(origin));
      running.set(origin, run);
      run.then((r) => saveReport(cfg.reportsDir, r)).catch(() => {}); // a failed run is reported to its caller below
    }
    return run;
  }

  return createServer(async (req, res) => {
    const send = (status: number, body: string, type = "text/html; charset=utf-8", headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": type, ...headers });
      res.end(body);
    };
    const home = async (status: number, notice = "") => send(status, homePage(await listReports([cfg.seedDir, cfg.reportsDir]), notice));
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method !== "GET") return send(405, "GET only", "text/plain");
      if (url.pathname === "/") return await home(200);
      if (url.pathname === "/healthz") return send(200, "ok", "text/plain");
      if (url.pathname === "/score") {
        const origin = toOrigin(url.searchParams.get("url") ?? "");
        await report(origin, url.searchParams.has("fresh"));
        return send(303, "", "text/plain", { location: `/s/${new URL(origin).host}` });
      }
      const m = /^\/s\/([^/]+?)(\.json)?$/.exec(url.pathname);
      if (m) {
        const origin = toOrigin(decodeURIComponent(m[1]!));
        const r = (await loadReport(cfg.reportsDir, origin)) ?? (await loadReport(cfg.seedDir, origin)) ?? (await report(origin, false));
        return m[2] ? send(200, JSON.stringify(r, null, 2), "application/json") : send(200, reportPage(r));
      }
      return await home(404, "Page not found.");
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400;
      console.error(`score site: ${req.url}: ${(err as Error).message}`);
      await home(status, (err as Error).message).catch(() => send(500, "error", "text/plain"));
    }
  });
}
