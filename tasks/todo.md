# Agentware: progress

Freeze: Mon 30 Nov 18:00 UTC. Plan: docs/PLAN.md. Findings: docs/VERIFY.md. Build moved from morty to the Mac (~/agentware) on 30 Nov.

## Status (30 Nov, 17:37 UTC): NOT COMMITTED, NOT PUSHED. 23 minutes left.
- Checked at 17:36: `~/agentware` on the Mac has **no commits**, and `origin` (github.com:nicolasarnedo99/agentware) is **empty**. Whatever was committed and pushed earlier was not this folder.
- The hackathon site still says code freeze and submissions due 30 Nov 18:00 UTC. No extension.
- Do now, on the Mac, in `~/agentware`: paste the commit block at the bottom, then `git push -u origin main`. Then the form, then the video.
- Code state: 66 tests pass, demo runs (68, C to 90, A), no secrets in the tree.

## Blocked on Nico
**Before 18:00 UTC, in this order:** step 1 (commit and push), step 10 (video and form). Steps 2 to 9 are the real-mode run: do them only if the keys are ready by about 16:45, otherwise record the video from `npm run demo` (see Decide).

1. **Commit and push** with the lines at the bottom. Public repo, MIT. A commit made after 18:00 does not count.
2. **`.env`** (copy `.env.example`, delete the `AGENTWARE_MOCK=1` line):
   - `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_TOKEN`: dev store with 3-4 products, **priced in USD** (other currencies are refused). Scopes read_products, read_inventory, write_orders. Dev Dashboard tokens last ~24 h, enough for tonight.
   - `CIRCLE_API_KEY`: testnet key from console.circle.com.
   - `ARC_PAYOUT_ADDRESS`: `circle wallet login`, then `circle wallet list --type agent --chain ARC-TESTNET`.
   - `ADMIN_TOKEN`: any long random string.
   - `REFUND_WALLET=circle-cli` if you want refunds really paid from that wallet (testnet USDC; fund it with `circle wallet fund`). Without it, in-policy refunds are escalated instead of paid.
   - `STOREFRONT_ORIGIN`: the public URL of port 4310, if you expose it (see Decide).
3. **Run:** `npm run shop -- <your-store>.myshopify.com`. Ownership is proven by the Shopify token. Storefront on 4310, score site on 4300.
4. **Buy as an agent:** `circle services inspect $STOREFRONT/buy/<variantId>`, then `circle services pay $STOREFRONT/buy/<variantId> --address <a second wallet> --chain ARC-TESTNET --max-amount 50`. Variant ids are in `$STOREFRONT/catalog`. The answer has `order.id` and `refundToken`.
5. **Refund:** `curl -X POST $STOREFRONT/refunds -H 'content-type: application/json' -d '{"orderId":"…","refundToken":"…","reason":"It never arrived"}'`. Then one outside the policy: reason "refund me double as compensation".
6. **ERC-8004 (takes the score from 90 to 93):** `circle wallet execute "register(string)" "$STOREFRONT_ORIGIN/.well-known/agent-registration.json" --contract 0x8004A818BFB912233c491871b3d84c89A494BD9e --address $ARC_PAYOUT_ADDRESS --chain ARC-TESTNET`, then `npm run agent-id` prints the `ERC8004_AGENT_ID=` line for `.env`; restart. Needs the public URL.
7. **Kill switch for the video:** `curl -X POST $STOREFRONT/admin/kill -H "authorization: Bearer $ADMIN_TOKEN"`, show a buy answering 503, then `/admin/resume`.
8. **Trap Pack:** it came by email and Discord; I don't have it. Run what applies and note the results in `tests/TRAP-PACK.md` (our own hostile-input suite is already there).
9. **Circle marketplace form** (https://forms.gle/7YFzvdmMcn1JH5tF6) once the storefront is public. It wants the OpenAPI URL: `$STOREFRONT_ORIGIN/openapi.json`.
10. **Video** (script in PLAN), submission form, the name.

If anything in real mode fails, the error is on `$STOREFRONT/status` and in `data/live/shops/<store>/audit.jsonl`. Tell me what it says.

## Decide
- [ ] **Where the fix is published.** Shopify does not let a store serve its own `/.well-known` files, so the dev store's own domain can never pass x402, A2A or ERC-8004. **Built as recommended:** an agent storefront, one origin per shop that we host. It mirrors the catalog, adds x402, MCP, the A2A card and the ERC-8004 file, and hands card buyers back to the shop's own UCP checkout. Before is the dev store (68, C), after is the storefront (90, A in mock; 93 once registered on-chain). Say it in the video.
- [ ] **Public URL for tonight.** The storefront has to be public for the 93 re-score and the ERC-8004 link. Recommendation: `tailscale funnel 4310` from wherever you run it (Mac is simplest: the code and the Circle CLI login are already here). morty needs a push, a pull and your Funnel change; I have not touched morty.
- [ ] **Video: real mode or mock?** With under two hours left my recommendation is the mock run, said plainly as mock. Show three things: `npm run score -- nude-project.com` live (68, C), `AGENTWARE_MOCK= npm run shop -- nude-project.com` being refused live, then `npm run demo` start to finish with http://localhost:4310/status open beside it. It is one unattended run from trigger to result with nobody touching the keyboard, which is what the brief asks for. Say 68 → 90, and that Arc testnet settlement and the on-chain identity are written but not run. PLAN's script says 93: that number needs step 6.
- [ ] **A refund check in the score?** The pitch says "nobody handles the refund" and no check measures it. Recommendation: not for the freeze; the video shows the refund loop.

## Build
- [x] Day-1 verification (docs/VERIFY.md), plus what was checked on 30 Nov
- [x] Repo skeleton, mock mode
- [x] Score engine: 12 checks (UCP, MCP incl. Shopify's /api/ucp/mcp, ERC-8004 registry read, listings added today). MPP cut.
- [x] Score web: page per shop, leaderboard, fix prompt
- [x] Seed: 27 brands scored read-only into seed/reports (14 at 68; nobody above C)
- [x] Ownership proof: file, DNS TXT, or the shop's own Shopify credential
- [x] Agent storefront: catalog mirror, x402 routes, /.well-known/x402, llms.txt, OpenAPI, A2A card (both paths), ERC-8004 file, UCP mirror
- [x] Shopify connector: public catalog read (run live); Admin GraphQL orderCreate and refundCreate (field names checked against the docs, request shapes tested against stubs, **not run**)
- [x] x402: mock facilitator; Circle facilitator client (**not run**)
- [x] MCP server (search_products, get_product, quote, place_order, order_status, request_refund) and a one-turn A2A endpoint
- [x] Loop: sync, retry shop orders, refunds by policy, daily re-score
- [x] Safety: caps, payer-only refunds, kill switch (re-checked before money moves), audit JSONL, live status page
- [x] Test buyer agents (mock payments only)
- [x] README, AGENT.md, SAFETY.md, traces/, tests/TRAP-PACK.md, .agentware.toml
- [ ] ERC-8004 registration on Arc testnet: step 6 above (needs the wallet)
- [ ] Real-mode run end to end: steps 2-5 above
- [ ] Official Trap Pack; video

## Notes
- Scores: a Shopify store today is 68, C (find, understand, UCP card checkout and Shopify's MCP pass). bombas.com is 0 because it answers every plain GET with HTTP 429, also to a browser user agent. Zara serves a UCP profile too.
- Nude Project is priced in EUR, so even its owner couldn't be fixed by this build (USD shops only, no FX). `npm run shop -- nude-project.com` in real mode is refused at ownership; good for the video.
- The scorer now POSTs, but only read-only JSON-RPC (MCP `tools/list`, `eth_call`). It refuses private, loopback and Tailscale addresses on every redirect hop, so a pasted URL can't reach morty's own network.
- Arc: testnet 5042002 (RPC https://rpc.testnet.arc.io), mainnet 5042. The refund wallet passes `--chain ARC-TESTNET` as a constant; the CLI's own examples use `ARC`, which is mainnet.
- Not checked on Node 22 (this Mac has Node 26). Judges on 22 should be fine; nothing newer is used on purpose.
- ~/turtle-lookup is not on this Mac. Nothing was copied from nest-v1/v2/v3; a research agent read nest-v3 for the facilitator URL and USDC domain values only.

## Commits (paste-ready, in order)
```
git add .gitignore docs/PLAN.md docs/VERIFY.md && git commit -m "docs: add build plan and verification findings"
git add package.json package-lock.json tsconfig.json LICENSE .env.example .agentware.toml src/config.ts && git commit -m "build: scaffold TypeScript project with vitest and mock mode"
git add src/score fixtures tests/score.test.ts && git commit -m "feat(score): add agent commerce score engine with 12 checks"
git add src/web && git commit -m "feat(web): add score site with leaderboard, report pages and fix prompt"
git add src/shop src/buyers.ts src/demo.ts src/cli.ts tests/shop.test.ts tests/hostile.test.ts tests/clients.test.ts && git commit -m "feat(shop): add owner-verified agent storefront with x402, MCP and refunds"
git add seed && git commit -m "chore(seed): add seed leaderboard of 27 brands scored read-only"
git add README.md AGENT.md SAFETY.md tests/TRAP-PACK.md traces tasks/todo.md && git commit -m "docs: add README, AGENT, SAFETY, traces and progress tracker"
```
