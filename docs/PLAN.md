# Agentware entry: agent commerce score + a shop that sells to agents by itself

Planning document, written before kickoff (allowed by the brief: "planning docs, prompt sketches and stack choices before kickoff"). No code exists until kickoff, Fri 27 Nov 18:00 UTC (22:00 UTC+4). Code freeze and submission: Mon 30 Nov 18:00 UTC. Rules: https://agentwarehack.com/brief/

Working name: **TBD** (Nico names it). Repo: new, public, MIT, created at kickoff on morty. Nothing from nest-v1/v2/v3 is copied; what carries over is what we learned.

## The pitch

You have a shop. Agents can check out with a card; they can't pay you in USDC, and nobody handles the refund. Paste your link.

(Reworded 30 Nov. Shopify now ships UCP agent checkout on every store, so "agents can't buy from it" is false for Shopify: see docs/VERIFY.md. What is still missing is a stablecoin rail, an identity agents can verify, and a seller side that runs itself.)

1. **Agent Commerce Score**, free, for any shop: 0 to 100 and a letter, for how easily an agent can find, understand, buy from and trust it. Like Fern's Agent Score for docs (https://buildwithfern.com/agent-score), but for commerce, including AI SEO.
2. **Fix it**, for a shop whose owner proves it is theirs: agents publish what the score found missing (an x402 route paid in USDC, an A2A card, an ERC-8004 identity, a listing application), host it, keep it running (stock, orders, refunds), and re-score. The before-and-after number is the demo, and the jump comes from exactly those: x402, the A2A card, ERC-8004 and the shop running itself.

Why it matters, in Nico's own published words ("Where are agent payments going?", nicolasarnedo.dev, problems 3 and 6): "Only the buyer has an agent… The seller still handles stock, delivery, cancellations and refunds by hand", and "Nothing in x402 says how a wrong payment is returned".

Track: **Open Track**. Rubric: autonomy 30, usefulness 25, reliability 20, engineering 15, demo 10; +1 each for guardrails in code, live monitoring, kill switch, audit trail.

## Decisions taken (27 Nov)

- Score any public shop, read-only. Fix only shops whose owner proved ownership. The demo's "fix" runs on a Shopify development store Nico owns; Nude Project (Shopify, public `/products.json`) appears only as a scored brand, never published under, never sold for. Say so in the video.
- Chain: **Arc testnet** (eip155:5042002; eip155:5042 is Arc mainnet, never paid or registered on). USDC `0x3600000000000000000000000000000000000000`, Circle's x402 facilitator (works today from morty under Nest's lookup). ERC-8004 Identity Registry `0x8004A818BFB912233c491871b3d84c89A494BD9e` is deployed on Arc testnet (checked 27 Nov: code present; `0x8004B663…8713` too).
- Build and host on **morty** (Hetzner, 1 vCPU, 1.9 GB, Node 22, Claude Code 2.1.318, tmux, Tailscale Funnel already serving HTTPS). Nico drives it from his phone over Tailscale SSH.

## Part 1: the score

Read-only HTTP checks, one request each, generic User-Agent, 10 s timeout, results cached per domain. Each check: pass / partial / fail, with the evidence (the URL fetched and what was found) and a one-line fix. Shareable page per domain, a leaderboard, and a copyable "prompt to fix these issues" like Fern's.

| Group | Check | How |
|---|---|---|
| Find | AI crawlers allowed | `robots.txt` rules for GPTBot, ClaudeBot, PerplexityBot, Google-Extended, OAI-SearchBot |
| Find | llms.txt | `/llms.txt` exists, parses, links products or a catalog |
| Find | Product structured data | schema.org `Product`/`Offer` JSON-LD on a product page (price, currency, availability) |
| Find | Sitemap with products | `/sitemap.xml` reachable, product URLs present |
| Understand | Machine-readable catalog | `/products.json` (Shopify) or a feed linked from llms.txt; prices and stock readable without rendering |
| Understand | Pages an agent can read | product page size, content without JS, no bot wall on a plain GET (Cloudflare 403/challenge = fail) |
| Buy | UCP checkout | `/.well-known/ucp` profile with the `dev.ucp.shopping.checkout` capability (card checkout; every Shopify store has it) |
| Buy | MCP server | advertised in the UCP profile (Shopify's `/api/ucp/mcp`), the ERC-8004 registration or llms.txt; answers `tools/list` |
| Buy | x402 | `/.well-known/x402` per the discovery WG draft; a product route answers 402 with valid CAIP-2 networks |
| Buy | MPP | detect only (stretch): an MPP challenge on a payable route |
| Trust | A2A agent card | `/.well-known/agent-card.json` (verify the current A2A path before coding) |
| Trust | ERC-8004 identity | `/.well-known/agent-registration.json` names an agent; `tokenURI` in the registry (Arc, Base) points back at the domain |
| Trust | Listed where agents look | Circle Discovery API (`api.circle.com/v2/x402/discovery/resources?query=`, keyless) or Stripe Directory (`www.stripe.directory/api/directory/search`); CDP Bazaar not checked |

Weights: Find 25, Understand 20, Buy 35, Trust 20, split evenly over the checks in a group. A Shopify store today passes Find, Understand, UCP and MCP and lands at **68, C**: findable, readable, buyable by card. The 32 points it lacks are x402 (11.67), the A2A card, ERC-8004 and a listing (6.67 each), which is what the fix publishes. A shop with nothing agent-specific and average SEO lands around 30, F.

Seed leaderboard: ~20 Spanish and global fashion and D2C brands on Shopify, scored once, read-only.

## Part 2: fix it

**Ownership first**, before anything is published or paid: a DNS TXT record or a file at `/.well-known/<name>-verification` with a code we issue. This is also the main guardrail.

Then, from the owner's Shopify (custom app Admin API token) and a payout address on Arc:

- The fix is published on an **agent storefront**: one origin per shop that we host (a port on morty behind Funnel for the demo; `agents.yourshop.com` pointed at us in production). Shopify does not let a store serve its own `/.well-known` files, so the storefront mirrors the shop's catalog and adds everything below; its `/.well-known/ucp` hands card buyers back to the shop's own UCP checkout. The re-score is the storefront's score.
- **x402 API** on that storefront:
  `GET /catalog`, `GET /products/:id` free; `POST /orders` answers 402 for the exact total in USDC on Arc, settled by Circle's facilitator; on settlement the order is created in Shopify (Admin API), so fulfilment stays the shop's.
- **MCP server** (Streamable HTTP): `search_products`, `get_product`, `quote`, `place_order` (returns the x402 requirement), `order_status`, `request_refund`.
- `/.well-known/x402`, `/llms.txt`, A2A agent card, all generated from the catalog.
- **ERC-8004** registration on Arc testnet: `type` registration-v1, services `[x402, MCP, A2A]`, `x402Support: true`. The agent wallet is not a field in the file: it is set on-chain with `setAgentWallet` (see VERIFY.md).
- **Listings**: Circle's marketplace and Stripe Directory if they have a seller submission path (check on day 1); CDP Bazaar lists only services settled through Coinbase's facilitator and only after a first sale, and Nico's own census found 99.3% of its resources list Base, so Bazaar needs a Base Sepolia option through CDP (stretch, needs a CDP key).

## Part 3: the part that runs unattended (where the autonomy score comes from)

A loop per shop, every few minutes:
- sync catalog, prices and stock from Shopify; republish the generated files; mark sold-out items unpayable;
- take orders from buyer agents, create them in Shopify, answer `order_status`;
- **refunds**: a buyer agent's `request_refund` is classified by the model (wrong item, not delivered, changed mind, other); the refund policy is code: allowed reasons, window, per-order and per-day caps; refunds go only to the original payer, on the same rail; anything outside the rules is escalated to the owner, never paid;
- re-score daily and keep the history (the chart on the shop's page).

Model use (judgment only, per coding rule 5): read the shop's pages into catalog descriptions where the feed is thin; classify refund requests; write the fix prompt in the score report. Everything with money is code. Model at runtime: Claude through the API (an API key, not a Claude subscription: a subscription covers the Claude Code session that builds this, not a deployed service, and judges run it with their own key). Without a key the shop runs on rules alone: refunds outside the clear cases are escalated, never guessed. The build itself: Claude Code on morty, logged in with Nico's account, Opus 5.5 at medium effort.

## Safety (the +4)

- Guardrails in code: ownership proof before publishing; per-order cap; daily refund cap; refunds only to the payer of that order; prices only from the shop's own catalog, never from a buyer's message.
- Live monitoring: a status page per shop (orders, refunds, last sync, errors) and a heartbeat.
- Kill switch: one endpoint and one file flag per shop and globally; when set, every payable route answers 503 and the loop stops.
- Audit trail: append-only JSONL of every decision with its inputs, committed sample traces in `traces/`.

## Judges in under 15 minutes

`.env.example`, one command, and a **mock mode**: a local mock Shopify (fixture catalog) and a local x402 settle stub, so a judge runs the whole loop with no keys and no money. Real mode on Arc testnet uses faucet USDC. Three scripted test buyer agents: one over MCP, one over raw x402, one that asks for a refund.

Repo layout (advisory, from the brief): README.md, AGENT.md, SAFETY.md, .env.example, traces/, tests/ (with the Trap Pack results committed), LICENSE, .agentware.toml.

## Video, 3 minutes

0:00 the problem in one sentence: "agents can check out with a card; they can't pay you in USDC, and nobody handles the refund" (quote the essay: only the buyer has an agent). 0:15 paste nude-project.com: **68, C**. Say what the score says: agents can find it, read it and check out by card through Shopify's UCP; no x402, no agent card, no on-chain identity, not listed. Scored read-only, nothing is published for a brand we do not own. 0:40 paste the dev store: also 68, C. Prove ownership. 1:00 the fix publishes the agent storefront: x402 in USDC on Arc testnet, MCP, A2A card, ERC-8004 registration, listing application; re-score **93, A** (the listing is the missing 7 until Circle approves it). 1:40 walk away: a buyer agent finds the storefront, pays over x402 on Arc, the order lands in Shopify. 2:20 another asks for a refund and the shop refunds it by policy, to the payer, on the same rail; one asks outside policy and is escalated, not paid. 2:45 kill switch, every payable route answers 503.

## Schedule (UTC+4)

- Fri 22:00 to Sat 14:00: repo, score engine with 8 checks, scored leaderboard of 20 brands, shareable pages.
- Sat: ownership proof, Shopify connector, x402 API on Arc, MCP server, generated well-known files, ERC-8004 registration.
- Sun morning: the loop (sync, orders, refunds), kill switch, audit, status page, test buyers.
- Sun afternoon: mock mode, README for judges, Trap Pack, video. Freeze 22:00.
Cut order if late: MPP detection, Bazaar, Stripe/Circle listing submissions, re-score history chart.

## Needed from Nico (none of it is code)

1. Registered (Tally confirmation, 25 Nov). Claim the perks before kickoff; Treg's needs an opt-in by 28 Nov. Join the Discord.
2. A Shopify development store (Partner account) with a few products, and a custom app with an Admin API token (orders write, products read). Entered by Nico on morty, never in chat.
3. Claude Code login on morty (Nico's account); an Anthropic API key for the shop's runtime model.
4. The shop's wallet: a Circle Agent Wallet on Arc testnet, through the Circle CLI or Nico's published `agent-wallet-mobile` package (an open-source library, allowed). It receives the x402 payments (payTo) and sends refunds. Login needs Nico's emailed code on morty. Verify on day 1: transfers from the agent wallet on Arc testnet, and how long a session lasts (session refresh is not built in the package). Judges' mock mode uses a local wallet instead.
5. The name.

## Verify on day 1 (not checked yet)

- Current A2A agent card path and fields.
- Whether Circle's Agent Marketplace and Stripe Directory accept seller submissions, and how.
- ERC-8004 registration file fields for a domain link-back (current draft).
- Circle facilitator on Arc still settles for a new payTo (it did for Nest's lookup).
- Shopify Admin API: order creation with a custom payment line for an externally paid order.
