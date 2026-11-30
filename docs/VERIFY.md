# Verify on day 1: findings (28 Nov 2026)

Checked from the live docs and APIs on 28 Nov. Open points are marked **unconfirmed**. The two credential-bound items, the Circle facilitator on Arc for a new payTo and agent-wallet transfers and session length, wait for Nico's Circle login.

## Shopify already ships agent checkout (UCP) on every store

This was not in the plan. Every Shopify store we scored serves a generated `/llms.txt` that sends agents to the Shop skill and the Universal Commerce Protocol. `/.well-known/ucp` returns a UCP profile (version `2026-08-25`) with an MCP endpoint at `https://<shop>.myshopify.com/api/ucp/mcp`, plus cart, checkout, fulfillment, discount, buyer-consent and order capabilities. Payment is Shop Pay, authorised by the buyer. So agents *can* already buy from a Shopify shop over MCP, and "agents can't buy from it" is no longer true for Shopify. The gaps that remain are no stablecoin or x402 rail, no autonomous seller side (refunds and stock run by hand), no A2A card and no ERC-8004 identity. Seen on nude-project.com, allbirds.com and scuffers.com; spec at https://ucp.dev, Shopify docs at https://shopify.dev/docs/agents.

## A2A agent card

The card lives at `/.well-known/agent-card.json` (A2A 1.0, §8). The old `/.well-known/agent.json` was renamed in 0.3.0 (July 2025) and is still served by some SDKs and vendors. In 1.0 the required fields are `name`, `description`, `supportedInterfaces[]` (`url`, `protocolBinding` JSONRPC|GRPC|HTTP+JSON, `protocolVersion`), `version`, `capabilities`, `defaultInputModes`, `defaultOutputModes` and `skills[]` (`id`, `name`, `description`, `tags`). The 0.3 top-level `url`/`preferredTransport` moved into `supportedInterfaces`. Spec: https://a2a-protocol.org/latest/specification/, changes in https://raw.githubusercontent.com/a2aproject/A2A/main/docs/whats-new-v1.md. The score treats the legacy path or the 0.3 shape as partial. We will publish at both paths.

## ERC-8004 registration

ERC-8004 is a Draft (https://eips.ethereum.org/EIPS/eip-8004). The registration file has `type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"`, `name`, `description`, `image`, `services[]` of `{name, endpoint, version?}` (A2A, MCP, web, ENS, DID, email…), `x402Support`, `active`, `registrations[]` of `{agentId, agentRegistry: "eip155:<chainId>:<registry>"}` and `supportedTrust[]`.

The domain link-back is `https://<domain>/.well-known/agent-registration.json`, holding at least `registrations` with the matching `agentRegistry` and `agentId`. It is not needed when the agentURI file is served from that same domain.

The plan has `agentWallet` wrong. It is not a field in the file but a reserved on-chain key: it starts as the owner, cannot be set in `register()`, and changes only through `setAgentWallet(agentId, newWallet, deadline, sig)` with an EIP-712 or ERC-1271 signature from the new wallet. Registry calls are `register(string agentURI[, MetadataEntry[]])` and `setAgentURI`.

**Unconfirmed:** the reference contract ABI on Arc testnet against the EIP text.

## Listings

**Circle Agent Marketplace** takes manual applications reviewed by Circle: a Google Form (https://forms.gle/7YFzvdmMcn1JH5tF6) asking for the endpoint URL, the payout wallet (sanctions-screened) and a description. The service must publish an OpenAPI spec and answer 402; after approval it is health-checked continuously (https://developers.circle.com/agent-stack/agent-marketplace/get-listed.md). The discovery API `GET https://api.circle.com/v2/x402/discovery/resources` is keyless and returns `{x402Version: 2, items[], pagination}`; each item has `resource`, `type`, `accepts[]` (CAIP-2 network, asset, payTo, amount) and `metadata.provider` (https://developers.circle.com/agent-stack/agent-marketplace/discovery-api.md). **Unconfirmed:** whether testnet services are accepted. Some live entries use `eip155:5042`, not the 5042002 in our plan, so we still need to check which Arc chain id is testnet.

**Stripe Directory** (preview) lists you through a public Stripe profile (https://dashboard.stripe.com/profiles) or the email waitlist at https://docs.stripe.com/directory, so it needs a Stripe account. Its OpenAPI (https://www.stripe.directory/openapi.json) has no submit endpoint. Search is `GET /api/directory/search?query=…` (3+ chars, keyless, about 60 requests/min) and returns entries with `llms_txt`, `open_api_spec`, and `capabilities.mcp.servers` / `machine_payments`. Probably cut for this build.

## Shopify order for an externally paid order

Use GraphQL `orderCreate` (REST Admin has been legacy since Oct 2024; https://shopify.dev/docs/api/admin-graphql/latest/mutations/orderCreate). It needs `write_orders`. Pass `financialStatus: PAID` and a transaction `{kind: SALE, status: SUCCESS, gateway: "USDC (Arc testnet)", authorizationCode: <tx hash>, amountSet, test: true}`, with `options.inventoryBehaviour: DECREMENT_OBEYING_POLICY` (default `BYPASS`). Dev stores are limited to 5 new orders per minute. Refunds use `refundCreate` with an `@idempotent(key:)` directive since 2026-04. This only records the refund: the USDC goes back on-chain through our own code. Not yet run against a store.

**Token caveat:** community threads, not official docs, say legacy custom apps (a static admin token) cannot be created since 1 Jan 2026. Dev Dashboard apps instead get a client id and secret, exchanged for a token that lasts about 24 h (https://community.shopify.dev/t/starting-january-1-2026-you-will-not-be-able-to-create-new-legacy-custom-apps-this-will-not-impact-any-existing-apps/26798). This affects what Nico sets up.

## x402 discovery (used by the score)

`/.well-known/x402` is only a proposal: x402-foundation/x402 PR #2979 is open and unmerged (https://github.com/x402-foundation/x402/pull/2979), with an IETF individual draft, draft-hawkins-x402-dns-discovery. Its manifest is `{x402Version, kind, name, description, resources: [url | {url, method, description}]}`, and the live 402 is the source of truth. The v2 402 carries base64 JSON in the `PAYMENT-REQUIRED` header, with `accepts[]` of `{scheme, network (CAIP-2), amount, asset, payTo, maxTimeoutSeconds, extra}`. The v1 402 uses a JSON body and named networks (https://raw.githubusercontent.com/x402-foundation/x402/main/specs/x402-specification-v2.md). The coinbase/x402 repo has moved to x402-foundation/x402.

## Checked on 30 Nov

**Arc chain ids.** docs.arc.io/arc/references/rpc-endpoints: testnet is `5042002` (RPC `https://rpc.testnet.arc.io`), mainnet is `5042` (`https://rpc.mainnet.arc.io`). The `eip155:5042` entries in Circle's discovery API are mainnet services. We use 5042002 only. The public RPC caps `eth_getLogs` at about 10,000 blocks (roughly 75 minutes) and rate-limits bursts.

**ERC-8004 on Arc testnet.** The Identity Registry at `0x8004A818…BD9e` answers `tokenURI(uint256)` for a registered id and reverts for an unknown one, so the registry is an ERC-721 and the score reads `tokenURI`. Arc's tutorial registers with `register(string agentURI)` from a Circle wallet.

**Circle Facilitator Service.** Base URL `https://api.circle.com/v1/facilitator/x402` with `/verify`, `/settle`, `/supported`. Auth is `Authorization: Bearer <Circle API key>`. Its keyless `/supported` lists `exact` on `eip155:5042002` with asset `0x3600…0000`, 6 decimals and `extra {name: "USDC", version: "2"}`. `/settle` can answer 200 with `success: false` and `errorReason: "settlement_pending"`: not paid yet, retry with the same signed payment. **Unconfirmed:** a live verify or settle (needs the key), and the minimum settlement amount.

**Circle CLI as a buyer.** `circle services inspect` against our storefront's `/buy/<variantId>` reports it payable: $18 USDC, scheme exact, transfer eip3009, chain `eip155:5042002`, client supported. So Circle's x402 client accepts our 402. `circle services pay` (needs a logged-in wallet) was not run.

**Shopify catalog.** `/meta.json` gives the shop currency and `/products.json?limit=250` the catalog on live stores (read on allbirds.com, 250 products, 2,775 variants). Nude Project is priced in EUR, so even its owner could not be fixed by this build: only USD shops are priced in USDC.

**UCP beyond Shopify.** zara.com serves a UCP profile too (version 2026-04-08) with the checkout capability, and no MCP endpoint in it.
