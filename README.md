# Agent Commerce Score, and a shop that sells to agents by itself

Agentware 2026 entry, Open Track. Working name; MIT.

An AI agent can already check out at most online shops with a card: Shopify ships UCP agent checkout on every store. What it cannot do is pay the shop in USDC, verify who it is dealing with, or get a refund without a person on the seller's side. This project does two things about that.

The **score** takes any shop URL and returns 0 to 100 and a letter for how easily an agent can find the shop, understand it, buy from it and trust it. Twelve read-only checks, each with the URL it fetched, what it found and a one-line fix, plus a prompt you can paste into a coding agent. A Shopify store today scores 68, C.

The **fix** is for a shop whose owner has proved it is theirs. It publishes an agent storefront for that shop: the same catalog, payable in USDC over x402 on Arc testnet, with an MCP server, an A2A agent card and an ERC-8004 registration file. Then it runs unattended. It re-reads stock and prices from the shop, takes paid orders and creates them in the shop's own system, answers order status, and settles refund requests by a policy written in code: in-policy refunds go back to the payer, everything else is escalated to the owner and not paid.

## Run it (no keys, about two minutes)

Node 22 or newer.

```
npm install
npm run demo
```

The demo runs in mock mode: a fixture Shopify store, a local settle stub instead of a facilitator, a mock wallet. No network, no keys, no money. It scores the store (68, C), tries to fix a shop it cannot prove it owns and is refused, proves ownership of the fixture store, publishes its storefront, scores that (90, A), and then three scripted buyer agents use it: one pays over raw x402, one buys through MCP, one asks for a refund inside the policy and then for one outside it. It ends with an underpayment attempt and the kill switch. Each step prints `ok` or `FAIL`.

It then stays up so you can look around:

- http://localhost:4300 is the score site: leaderboard, a page per shop, the fix prompt. Paste `dev-store.test` or `bare-shop.test`.
- http://localhost:4310 is the agent storefront, and http://localhost:4310/status is its live view: what it sold, refunded, escalated, and the last decisions with their inputs.
- `data/demo/<run>/shops/dev-store.test/audit.jsonl` is the audit trail of that run. A committed copy of one run is in `traces/`.

`npm test` runs 66 tests, including the whole demo over HTTP, a set of hostile inputs (`tests/hostile.test.ts`) and the request shapes of the real-mode clients against stubs.

## Score a real shop

```
npm run score -- allbirds.com        # one shop, in the terminal
AGENTWARE_MOCK= npm run serve        # the score site against the live web
```

Scoring is read-only: plain GETs, plus two read-only JSON-RPC calls (MCP `tools/list` and an `eth_call`). The leaderboard in `seed/reports/` is 27 fashion and D2C brands scored once on 30 Nov 2026. Nothing was published for any of them, and nothing can be: the fix refuses a shop until ownership is proven.

## Real mode (Arc testnet)

Unset `AGENTWARE_MOCK`, fill in `.env` from `.env.example`, then `npm run shop -- your-store.myshopify.com`.

| Key | What for | Tier |
|---|---|---|
| `CIRCLE_API_KEY` | x402 verify and settle through Circle's Facilitator Service | testnet key, free |
| `ARC_PAYOUT_ADDRESS` | where the shop's USDC lands (Arc testnet, `eip155:5042002`) | any address you control |
| `SHOPIFY_STORE_DOMAIN`, `SHOPIFY_ADMIN_TOKEN` | create paid orders in the shop; also proves the shop is yours | a Shopify development store, free |
| `ADMIN_TOKEN` | the kill switch endpoint | you choose it |
| `REFUND_WALLET=circle-cli` | optional: pay in-policy refunds from the payout address through the Circle CLI's logged-in agent wallet | Circle CLI, `circle wallet login` on this machine |
| `ANTHROPIC_API_KEY` | optional: labels refund requests (Claude Haiku) | pay as you go; without it, keyword rules do the labelling |

A real buyer is any x402 v2 client with testnet USDC. With the Circle CLI: `circle services inspect <storefront>/buy/<variantId>` shows the terms, and `circle services pay <storefront>/buy/<variantId> --address <your wallet> --chain ARC-TESTNET` pays. The answer holds the order and its refund token.

Only Arc testnet is supported. Arc mainnet (`eip155:5042`) appears in the code only as a chain the scorer can read; nothing pays or registers there.

## Honest limits

Real mode is written and unit-tested against stubs, and has not been run end to end. The Circle facilitator client, the Shopify Admin calls (`orderCreate`, `refundCreate`) and the Circle CLI refund wallet follow the documented shapes recorded in `docs/VERIFY.md` but have not met the real services. Two pieces were checked against the outside world without credentials: Circle's CLI reads the storefront's 402 as payable (`circle services inspect`: exact, eip3009, `eip155:5042002`, client supported), and the catalog reader parses live Shopify catalogs. Mock mode is the path that is tested.

Refunds in real mode are paid only with `REFUND_WALLET=circle-cli`. Without it an in-policy refund is escalated to the owner with the reason "no refund wallet is configured". Either way a refund is never reported as paid unless the transfer command succeeded.

The ERC-8004 registration file is served, the on-chain registration is not done. The score says so: that check is partial, which is why the storefront scores 90 and not 93.

The storefront is not listed anywhere. Circle's Agent Marketplace reviews applications by hand and Stripe Directory needs a Stripe profile, so the listings check fails for it.

The test buyers send unsigned payments, which only the mock facilitator accepts. A real buyer needs a funded wallet on Arc testnet.

The storefront is its own origin, not the shop's domain. Shopify does not let a store serve its own `/.well-known` files, so the after score is the storefront's. In production the owner would point `agents.theirshop.com` at it.

Only shops priced in USD: one USD is one USDC and there is no exchange rate source. Other currencies are refused at sync.

The A2A endpoint answers one stateless message with matching products. It is enough for the agent card to be true, not a negotiating agent.

One shop per process, state in a JSON file, and only the first 250 products of the catalog. Fine for a demo store.

The official Trap Pack has not been run against this build; see `tests/TRAP-PACK.md` for what was tested instead.

## Layout

```
src/score/     the score: checks, engine, fetcher with the private-network guard, report store
src/web/       score site
src/shop/      ownership proof, catalog sync, x402, orders, refunds, MCP, A2A, storefront, loop
src/buyers.ts  three scripted buyer agents
src/demo.ts    the mock-mode run
fixtures/      fixture shops and directory/RPC answers for mock mode
seed/          the seed leaderboard: brand list and scored reports
traces/        a full mock run: audit trail, what the mock Shopify received, terminal output
docs/          PLAN.md (the design), VERIFY.md (what was checked against live docs and APIs)
```

AGENT.md covers the architecture, tools and permissions. SAFETY.md covers what is enforced in code.
