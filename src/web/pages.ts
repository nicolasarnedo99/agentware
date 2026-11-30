import type { Report, ScoredCheck, Group } from "../score/types.ts";
import { fixPrompt } from "../score/format.ts";

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const host = (origin: string) => new URL(origin).host;

const CSS = `
:root{--bg:#fbfaf7;--fg:#1a1a1a;--muted:#6b6b6b;--line:#e4e0d8;--card:#fff;--pass:#1f7a4d;--partial:#b7791f;--fail:#b3261e;--accent:#2f4cdd}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#ececec;--muted:#9a9a9a;--line:#2c2c2c;--card:#1c1c1c;--pass:#5fd19a;--partial:#e8b45a;--fail:#ff8a80;--accent:#8fa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 16px 64px}a{color:var(--accent)}h1{font-size:28px;line-height:1.2;margin:0 0 8px}h2{font-size:18px;margin:32px 0 12px}
.muted{color:var(--muted)}.small{font-size:14px}code,pre,textarea{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
form{display:flex;gap:8px;margin:20px 0}input[type=text]{flex:1;min-width:0;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font-size:16px}
button{padding:10px 16px;border:0;border-radius:8px;background:var(--fg);color:var(--bg);font-size:15px;cursor:pointer}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:12px 0}
.hero{display:flex;gap:20px;align-items:center;flex-wrap:wrap}.num{font-size:64px;font-weight:700;line-height:1}.grade{font-size:28px;font-weight:700;border:2px solid currentColor;border-radius:10px;padding:2px 12px}
.groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:16px}.bar{height:6px;border-radius:3px;background:var(--line);overflow:hidden;margin-top:6px}.bar i{display:block;height:100%;background:var(--fg)}
.check{display:grid;grid-template-columns:64px 1fr auto;gap:4px 12px;padding:12px 0;border-top:1px solid var(--line)}.check:first-child{border-top:0}
.st{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding-top:3px}.pass{color:var(--pass)}.partial{color:var(--partial)}.fail{color:var(--fail)}
.ev{grid-column:2/4;font-size:13px;color:var(--muted);overflow-wrap:anywhere}.fix{grid-column:2/4;font-size:14px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 6px;border-top:1px solid var(--line)}th{font-size:13px;color:var(--muted);font-weight:500;border-top:0}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}textarea{width:100%;height:220px;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);resize:vertical}
.tag{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:1px 6px;color:var(--muted)}`;

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}

const FORM = `<form action="/score" method="get"><input type="text" name="url" placeholder="yourshop.com" aria-label="Shop URL" required><button>Score it</button></form>`;
const GROUP_NAMES: Record<Group, string> = { find: "Find", understand: "Understand", buy: "Buy", trust: "Trust" };

export function homePage(reports: Report[], notice = ""): string {
  const rows = reports
    .map((r, i) => `<tr><td class="n">${i + 1}</td><td><a href="/s/${esc(host(r.origin))}">${esc(host(r.origin))}</a>${r.mock ? ' <span class="tag">mock</span>' : ""}</td><td class="n"><b>${r.score}</b></td><td>${r.grade}</td>${(Object.keys(GROUP_NAMES) as Group[]).map((g) => `<td class="n">${Math.round(r.groups[g].points)}/${r.groups[g].max}</td>`).join("")}</tr>`)
    .join("");
  return page(
    "Agent Commerce Score",
    `<h1>Agent Commerce Score</h1>
<p class="muted">Agents can check out with a card. They can't pay you in USDC, and nobody handles the refund. Paste a shop to see how easily an agent can find it, understand it, buy from it and trust it.</p>
${FORM}${notice ? `<p class="fail">${esc(notice)}</p>` : ""}
<h2>Leaderboard</h2>
<div class="card scroll"><table><tr><th class="n">#</th><th>Shop</th><th class="n">Score</th><th>Grade</th>${Object.values(GROUP_NAMES).map((n) => `<th class="n">${n}</th>`).join("")}</tr>${rows || '<tr><td colspan="8" class="muted">No shops scored yet.</td></tr>'}</table></div>
<p class="muted small">Every shop here was scored read-only from public pages. Nothing is published for a shop unless its owner proves it is theirs.</p>`,
  );
}

function checkRow(c: ScoredCheck): string {
  const evidence = c.evidence.map((e) => `<div class="ev">${e.status || "no answer"} · <code>${esc(e.url)}</code> · ${esc(e.found)}</div>`).join("");
  return `<div class="check"><div class="st ${c.status}">${c.status}</div><div><b>${esc(c.title)}</b><br><span class="small">${esc(c.detail)}</span></div><div class="small muted">${c.points}/${c.max}</div>${evidence}${c.fix ? `<div class="fix">Fix: ${esc(c.fix)}</div>` : ""}</div>`;
}

export function reportPage(r: Report): string {
  const h = host(r.origin);
  const groups = (Object.keys(GROUP_NAMES) as Group[])
    .map((g) => {
      const v = r.groups[g];
      return `<div><div class="small"><b>${GROUP_NAMES[g]}</b> <span class="muted">${v.points}/${v.max}</span></div><div class="bar"><i style="width:${v.max ? (v.points / v.max) * 100 : 0}%"></i></div></div>`;
    })
    .join("");
  const sections = (Object.keys(GROUP_NAMES) as Group[])
    .map((g) => `<h2>${GROUP_NAMES[g]}</h2><div class="card">${r.checks.filter((c) => c.group === g).map(checkRow).join("")}</div>`)
    .join("");
  return page(
    `${h}: ${r.score}/100 · Agent Commerce Score`,
    `<p class="small"><a href="/">Agent Commerce Score</a></p>
<h1>${esc(h)}${r.mock ? ' <span class="tag">mock</span>' : ""}</h1>
<div class="card"><div class="hero"><div class="num">${r.score}</div><div class="grade">${r.grade}</div><div class="muted small">out of 100 · scored ${esc(r.scoredAt.slice(0, 16).replace("T", " "))} UTC<br>read-only, from public pages · <a href="/s/${esc(h)}.json">JSON</a> · <a href="/score?url=${encodeURIComponent(r.origin)}&amp;fresh=1">score again</a></div></div><div class="groups">${groups}</div></div>
${sections}
<h2>Prompt to fix these issues</h2>
<p class="muted small">Paste it into your coding agent. If the shop is yours and on Shopify, the fix can also be published for you once you prove ownership.</p>
<textarea id="p" readonly>${esc(fixPrompt(r))}</textarea>
<p><button onclick="navigator.clipboard.writeText(document.getElementById('p').value).then(()=>this.textContent='Copied')">Copy prompt</button></p>
${FORM}`,
  );
}
