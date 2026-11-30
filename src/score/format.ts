import type { Report } from "./types.ts";

const MARK = { pass: "PASS", partial: "PART", fail: "FAIL" } as const;

export function formatReport(r: Report): string {
  const lines = [
    `Agent Commerce Score for ${r.origin}${r.mock ? " (mock)" : ""}: ${r.score}/100, grade ${r.grade}`,
    Object.entries(r.groups).map(([g, v]) => `${g} ${v.points}/${v.max}`).join(" · "),
    "",
  ];
  for (const c of r.checks) {
    lines.push(`${MARK[c.status]}  ${c.title.padEnd(26)} ${c.points}/${c.max}  ${c.detail}`);
    for (const e of c.evidence) lines.push(`      ${e.status || "ERR"} ${e.url}: ${e.found}`);
    if (c.fix) lines.push(`      fix: ${c.fix}`);
  }
  return lines.join("\n");
}

/** The copyable "prompt to fix these issues": built from the report, no model involved. */
export function fixPrompt(r: Report): string {
  const open = r.checks.filter((c) => c.status !== "pass").sort((a, b) => b.max - b.points - (a.max - a.points));
  if (open.length === 0) return `${r.origin} passes every Agent Commerce Score check. Nothing to fix.`;
  const lines = [
    `You are helping the owner of ${r.origin} make the shop usable by AI shopping agents.`,
    `Its Agent Commerce Score is ${r.score}/100 (grade ${r.grade}), scored ${r.scoredAt.slice(0, 10)}. Fix the issues below, largest gain first. After each change, fetch the URL again and confirm the check would pass.`,
    "",
  ];
  open.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.title} (${c.status}, worth ${round(c.max - c.points)} points): ${c.detail}`);
    for (const e of c.evidence) lines.push(`   Seen: ${e.status || "no answer"} from ${e.url}: ${e.found}`);
    if (c.fix) lines.push(`   Fix: ${c.fix}`);
  });
  const passing = r.checks.filter((c) => c.status === "pass").map((c) => c.title);
  if (passing.length) lines.push("", `Already passing, do not change: ${passing.join(", ")}.`);
  return lines.join("\n");
}

const round = (n: number) => Math.round(n * 100) / 100;
