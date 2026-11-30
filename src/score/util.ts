import type { Evidence, FetchResult } from "./types.ts";

export function ev(res: FetchResult, found: string): Evidence {
  return { url: res.url, status: res.status, found: res.error ? `request failed: ${res.error}` : found };
}

export function isOk(res: FetchResult): boolean {
  return res.status >= 200 && res.status < 300;
}

/** Shops often answer unknown paths with an HTML page and status 200. */
export function looksLikeHtml(res: FetchResult): boolean {
  const ct = res.headers["content-type"] ?? "";
  return ct.includes("text/html") || /^\s*<(!doctype|html)/i.test(res.body);
}

export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Bot walls: Cloudflare and similar challenge pages on a plain GET. */
export function botWall(res: FetchResult): string | null {
  if (res.headers["cf-mitigated"] === "challenge") return "Cloudflare challenge (cf-mitigated: challenge)";
  if ((res.status === 403 || res.status === 503 || res.status === 429) &&
      /just a moment|cf-chl|attention required|captcha|access denied|are you a robot/i.test(res.body)) {
    return `bot wall (HTTP ${res.status} challenge page)`;
  }
  return null;
}
