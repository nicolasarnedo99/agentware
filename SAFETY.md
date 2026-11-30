# Safety

What is enforced in code, where, and what is not fixed. Nothing here depends on a prompt.

## Guardrails

**Nothing is published for a shop until ownership is proven.** `verifyOwnership` (`src/shop/ownership.ts`) accepts a code we issued in a file on the shop's domain, the same code in a DNS TXT record, or a Shopify Admin credential that Shopify itself says controls that domain. The `Shop` constructor calls `requireOwned` and throws otherwise, so no storefront, x402 route, MCP server, agent card or registration file can exist for an unproven shop. Strangers' shops are only scored, read-only.

**Prices come from the shop's catalog, never from a buyer.** `Shop.quote` reads only variant ids and quantities from a request. Variants with a zero, negative or unreadable price are left out of the catalog at sync and reported.

**A payment must be for exactly what was asked.** `mismatch` (`src/shop/x402.ts`) compares scheme, network, asset, recipient and amount, and the signed authorization's recipient and value, before the facilitator is called. A payment authorization is used once: its nonce is stored with the order.

**Caps.** Orders above `ORDER_CAP_USDC` are refused. Refunds are bounded per order and per rolling 24 hours (`DEFAULT_POLICY` in `src/shop/refunds.ts`).

**Refunds go only to the original payer, for the order's own total, once.** The recipient and amount are read from the stored order, not from the request. The requester must hold the refund token issued with the order. Reasons outside the policy, an expired window, a cap, a missing wallet or a failed transfer all end in an escalation to the owner, and the order stays unrefunded.

**Testnet only.** The network constant is Arc testnet (`eip155:5042002`), and the refund wallet passes `--chain ARC-TESTNET` to the Circle CLI as a constant. There is no code path that pays on mainnet.

**The scorer cannot be turned on our own network.** It fetches URLs that visitors paste and URLs found in those pages, so `httpFetcher` resolves every hop, including redirects, and refuses loopback, private, link-local and CGNAT (Tailscale) addresses.

## Kill switch

`POST /admin/kill` with the admin token, or a file named `KILL` in the shop's data directory, or one in the data root for every shop. The flag is checked on every quote, order and refund, and again immediately before the two steps that move money (settle, refund transfer), so a payment in flight when the switch flips is dropped unsettled. While it is on every payable route answers 503 and the loop does nothing. The catalog stays readable. `POST /admin/resume` clears it. Both are written to the audit trail. The demo shows it (step 10).

## Monitoring

`/status` on the storefront refreshes every five seconds: whether it is selling and if not why, ownership, kill switch, heartbeat, last sync, last error, orders and refunds with totals, paid orders the shop has not accepted yet, escalations, score history, and the last fifteen decisions with their inputs. `/status.json` is the same for machines.

## Audit trail

`audit.jsonl` in the shop's data directory, append-only, one JSON line per decision with its inputs: ownership checks and what each method found, every rejected payment and why, every paid order with payer, amount and transaction, shop order creation or failure, every refund with the request text, the label, who labelled it (model or rules), the amount already refunded that day and the outcome, kill switch changes, sync failures and re-scores. `traces/` holds one full run.

## Failure modes not fixed

A paid order can exist for a variant that sold out in the shop since the last sync, up to five minutes earlier. The order is created in Shopify with inventory policy obeyed, so it may fail there; it then shows as "not yet in the shop" on the status page and is retried, but it is not refunded automatically.

If the process dies between settlement and saving the order, the payment is on-chain and the order is not recorded. The facilitator's transaction is the only trace. Not handled.

A paid order that the shop accepted while its answer was lost would be created twice by the retry: Shopify's `orderCreate` takes no idempotency key. Not handled.

The mock facilitator cannot check signatures. Mock mode proves the flow and the rules, not cryptography.

The DNS check in the fetch guard and the connection are two lookups, so a DNS-rebinding attacker could in principle pass the guard. The scorer only returns one-line summaries of what it fetched, never bodies.

Keyword rules misread unusual phrasings, and they fail closed: anything they do not recognise is `other`, which is escalated.

The refund token is the only thing that authenticates a refund request. Whoever holds it can trigger a refund, which still goes to the payer.
