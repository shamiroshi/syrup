# What Syrup counts as TVL

The figure estimates the **gross market value of tokens held in pool vaults**. It includes both staked tokens and reward inventory, including rewards not yet earned. It is not a measure of user deposits alone, protocol revenue, or the proceeds someone could realize by selling the tokens.

**Live observation:** the public [TVL endpoint](https://syrup-ac.netlify.app/api/tvl) returned stake and reward vault entries, a numeric `pricedUsd` and Jupiter as a source when checked. This is a point-in-time observation, not evidence that every change in this checkout is deployed. The steps below describe the [snapshot calculation in this source](../netlify/functions/lib/tvl-compute.mjs). Treat changes under development as local until checked against a deployment.

1. Read the config, derive pool accounts for IDs below `poolCount`, and add the configured official pool if not already listed. Read both token vaults per decoded pool, including ended pools. Use actual balances, not the pool's `total_staked` or cumulative rewards funded. A compounded reward moves between vaults; it isn't added separately as a pending claim.
2. Divide each balance by `10^mint_decimals`. Look up positive USD prices by mint using Jupiter Price v3, then Jupiter token search for misses, then DexScreener. The admin-set creation price is **not** a TVL fallback.
3. Jupiter quotes with reported finite liquidity at or below zero are skipped. DexScreener considers matching base-token pairs, highest reported liquidity first. It skips reported liquidity below $50 and skips missing liquidity when multiple matching pairs exist. These filters do not guarantee accurate or executable prices.
4. Sum `token amount × USD price` over priced vaults. Nonzero unpriced amounts are grouped by mint and excluded from `pricedUsd`. Inspect `vaults`, `rawAmount`, `decimals`, `priceUsd`, `priceSource`, `unpriced` and `computedAt` in the response. An unpriced token is not necessarily worthless.

For example, 100 staked tokens and 20 reward tokens of the same mint at $2 count as $240, not $200. An additional unpriced mint contributes no dollars to this estimate.

## Limits

The [counter](../app/src/components/TvlCounter.tsx) polls every 15 seconds. The function caches results in memory for 20 seconds and can return older data while refreshing, including across refresh failures. [HTTP caching](../netlify/functions/tvl.mjs) can add delay. RPC reads use confirmed commitment in multiple requests, not one atomic snapshot. Missing pool accounts may be skipped, unavailable vaults count as zero and missing mint decimals default to six. A failed request may leave the last result on screen with an error. Check individual balances and the timestamp before relying on the total.
