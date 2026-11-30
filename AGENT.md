# Agent

Track: Open. The job: run the selling side of a shop for buyer agents, unattended.

## What triggers it and what it produces

A shop owner pastes a link and proves the shop is theirs. From then on nobody touches it. Buyer agents arrive over HTTP (x402), MCP or A2A; a timer fires every five minutes. The results are orders in the shop's own system, USDC at the shop's address, refunds paid or escalated, a status page and an audit trail.

## Architecture

Two small HTTP servers and one loop, in one Node process, with no framework and no runtime dependencies.

The score engine (`src/score/`) runs twelve checks against a shop origin through one memoised fetcher, at most three requests in flight. Each check returns pass, partial or fail with evidence. The same engine scores strangers' shops for the leaderboard and re-scores the storefront daily.

The shop (`src/shop/shop.ts`) is one class holding the rules: `quote` prices a cart from the synced catalog, `order` turns a payment into an order, `refund` settles a refund request, `sync` is one loop tick. The storefront (`storefront.ts`), the MCP server and the A2A endpoint (`mcp.ts`) are thin layers over those four methods, so a rule cannot hold on one surface and be missing on another.

Everything the outside world sees is behind an interface with a mock and a real implementation: `Fetcher` (fixtures or HTTP), `Facilitator` (local stub or Circle), `ShopAdmin` (JSONL log or Shopify Admin GraphQL), `Wallet` (mock, or the Circle CLI's agent wallet). Mock mode swaps the implementations and nothing else.

## Tools the agent calls

| Tool | Action | Reversible? |
|---|---|---|
| Shop's public catalog (`/products.json`, `/meta.json`, `/.well-known/ucp`) | read | read-only |
| x402 facilitator `verify`, `settle` | take a payment | no; gated by the checks in SAFETY.md |
| Shopify Admin `orderCreate` | create a paid order | no; one per settled payment |
| Wallet `send` (`circle wallet transfer`, Arc testnet) | pay a refund | no; payer only, capped, opt-in |
| Shopify Admin `refundCreate` | record the refund | record only |
| Score fetcher | GET, plus read-only JSON-RPC POST | read-only |
| Anthropic Messages API | label a refund request | no side effect |

Tools it offers to buyer agents over MCP: `search_products`, `get_product`, `quote`, `place_order`, `order_status`, `request_refund`.

## Permissions

Shopify scopes: `read_products`, `read_inventory`, `write_orders`. The Circle key is a testnet key. The payout address is receive-only from the agent's side: it holds no key for it. The admin token only switches the kill switch. The process binds two ports and writes under `data/`.

## Models

The runtime uses a model for one thing: labelling a refund request as `wrong_item`, `not_delivered`, `changed_mind` or `other` (Claude Haiku 5.5, about ten output tokens per request). The label goes into a policy function written in code; the model never sees or sets an amount or an address, and any answer that is not one of the four labels is discarded in favour of keyword rules. Without an API key the keyword rules do all of it. Prices, payments, order creation, the score and the fix prompt use no model.

The build itself was done with Claude Code.

## The loop

Every `SYNC_SECONDS` (default 300): re-read the catalog and stock from the shop, mirror its UCP profile, retry any paid order the shop has not accepted yet, and once a day re-score the storefront and keep the history. Sold-out variants stop being payable at the next sync. If the shop cannot be read, the last good catalog is kept for an hour and then selling stops, because the prices can no longer be trusted.
