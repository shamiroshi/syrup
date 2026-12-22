# How the pools work

These rules describe the [program source](../programs/syrup-pools/src/lib.rs). See the [mainnet snapshot](../README.md) for deployment and authority references. The [IDL](../app/src/idl/syrup_pools.json) describes instruction inputs, accounts and events.

## Creation and cost

Community creators choose a stake mint, reward mint, start time, duration, name and initial positive reward amount. Duration is 5 seconds to 1,095 days. Auto-compounding requires equal mints. Classic SPL Token, supported Token-2022 mints and mixed pairs are accepted. The [extension allowlist](../programs/syrup-pools/src/token_utils.rs) permits metadata and token-group extensions, not transfer fees, hooks or permanent delegates. This does not establish market value or remove issuer risks such as a freeze authority.

The program burns SYRUP from the creator and funds a separate reward vault in the creation transaction. It verifies both the supply decrease and the creator's balance decrease. The burn does not go to a treasury. An unset mint or zero price prevents creation.

`burn_raw = ceil(100 × 10^8 × 10^mint_decimals / syrup_usd_price_e8)`

The [burn calculation](../programs/syrup-pools/src/pricing.rs) uses the admin's last stored USD price per whole SYRUP. It records a timestamp but imposes no price expiry or market-price check. The admin can change the amount required by updating the price. The execution-time value can differ from a preview.

For example, at finalized slot 484,756,926 the price field was `4708` ($0.00004708), SYRUP had six decimals and the calculation gave **2,124,044.180119 SYRUP**. This is a historical example, not a quote. The optional lamport fee to the treasury was zero then. `pool_creation_fee_syrup` is stored but is not an additional token transfer in `create_pool`. Normal Solana transaction fees and account funding still apply. Admin creation of the one official SYRUP pool skips the community burn and fee and permits zero initial rewards.

## Staking and settlement

Each pool controls separate stake and reward token accounts. The program records a position per pool and owner, not a transferable claim. The [account seeds](../programs/syrup-pools/src/state.rs) are `config`, `pool` plus little-endian u64 ID, `stake_vault` or `reward_vault` plus pool address, and `position` plus pool and owner addresses.

- New deposits require an active, unpaused pool. The owner may withdraw part or all of a position without waiting for the end time. Unstaking first settles the existing position; the all-amount sentinel includes any newly compounded stake.
- On stake or unstake, a manual pool pays pending rewards to the owner's reward account. An auto pool moves them into the stake vault and increases the position. Pending rewards do not earn another share until actually compounded.
- The owner can sign `harvest` for a payout or `compound` when both mints match. The program's explicit compound instruction checks mint equality, not the auto flag. The UI offers Compound for auto pools and Harvest for manual pools. Neither time passing nor a screen refresh submits a transaction.

## Where rewards come from

The [emissions code](../programs/syrup-pools/src/emissions.rs) uses integer base units. Initially the rate is the reward deposit divided by duration, rounded down. On an accounting update the program considers elapsed seconds within the pool schedule. An empty pool advances its accounting time without allocating rewards. Otherwise the amount emitted is capped by `reward_funded - reward_emitted`.

1. Add `floor(emission × 10^12 / total_staked)` to the cumulative reward per share.
2. The position's pending amount is `max(0, floor(amount × cumulative_share / 10^12) - reward_debt)`.
3. Payouts and compounds increase `reward_paid_out`. The program resets reward debt to the accrued amount for the updated position.

Anyone can call `update_pool_accounting`; this updates the pool, not individual positions. Rounding and empty periods can leave inventory undistributed. A small raw balance divided over many seconds can yield a zero rate. The [APR estimate](../app/src/lib/apr.ts) annualizes the current token rate over current stake without prices, future changes or compounding. Different stake and reward tokens make it particularly unsuitable as a financial return estimate.

## Contributions, funding and authority

- **Any contributor** can call `contribute` with a positive amount of the reward mint before the end, including before the start, when unpaused. It updates prior accrual, deposits the tokens, increments funded rewards and recalculates the rate. It cannot extend the schedule or grant withdrawal rights. Use the instruction, not a direct token transfer: a transfer alone does not increase `reward_funded`.
- **Community creator or official admin** can call `fund_pool` for their respective pool to add rewards, extend the schedule or both. Funding an ended pool requires an extension. Extensions count toward the duration cap from the original start. After funding or contribution, the rate is the reward vault balance minus reserved rewards, divided by seconds from the later of now and the start until the end, rounded down. Reserved rewards are `reward_emitted - reward_paid_out`.
- **Config admin** can transfer the role, change the treasury and fee fields, set the price, pause or unpause and create the official pool. Changing the SYRUP mint clears the price and is only allowed before official creation. Pause blocks both creation paths, new stakes, funding and contributions. It does not stop the clock or block unstake, harvest, compound, accounting updates or official surplus withdrawal.
- **Withdrawal limits:** there is no community reward recovery instruction, even after expiry. The official admin may withdraw only reward vault surplus above **all committed rewards** (`reward_funded - reward_paid_out`), including unallocated funding and contributions. It checks stake vault coverage and does not withdraw principal. Surplus can arise from a direct transfer outside the funding instructions.
- **Program upgrade authority** is a separate loader permission. It can replace the program logic, including these limits. Transfer of the config admin role does not itself transfer upgrade authority. Both roles pointed to the [same address at the recorded slot](../README.md); the address alone does not tell us how signing access is managed.
