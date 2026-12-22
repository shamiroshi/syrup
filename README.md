# Syrup

Syrup is a single-token staking application on Solana. Deposit one token and earn a share of rewards funded by the pool creator and contributors. There is no liquidity pair or transferable receipt token.

[Application](https://syrup-ac.netlify.app/) · [Pool rules and permissions](docs/protocol.md) · [TVL calculation](docs/tvl.md) · [Build and test](docs/development.md) · [Private disclosure](SECURITY.md)

## Before using a pool

- **Official pool:** stake SYRUP and earn SYRUP. Auto-compounding settles pending rewards on stake and unstake. You can also sign a compound transaction. A changing balance on screen is not continuous on-chain reinvestment.
- **Community pools:** anyone can create one when unpaused. Creators provide rewards up front and burn SYRUP targeting $100 at an **admin-set price**, not a live market price. Check the actual token amount before signing. Network fees, account rent and a configurable SOL fee are separate.
- **Contributions:** anyone can add reward tokens before a pool ends when unpaused. A contribution gives no stake, refund right or control over the schedule.
- **Withdrawals:** there is no program lock period. Only the position owner can unstake, including after the pool ends. Transactions still depend on the network, token and vault transfers succeeding.
- **Risk:** the program is upgradeable. The config admin and upgrade authority were the same address at the snapshot below. Today's instruction limits are not immutable. Pool listings are not endorsements; token value and liquidity can change. The displayed APR is a token ratio, not a guaranteed USD return.

## Solana mainnet

These are public explorer links. Verify mint addresses rather than names or logos.

- Program: [`14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE`](https://explorer.solana.com/address/14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE)
- SYRUP mint (Token-2022): [`R5cJa46bYHMYrX1uCapJoHths1Y5Pd1uDtxbYZSyrUp`](https://explorer.solana.com/address/R5cJa46bYHMYrX1uCapJoHths1Y5Pd1uDtxbYZSyrUp)
- Official pool (ID 0): [`D2ZASrM4yTmtn4Gd5NWMFNqh3f282a26ykqDcnh2Z2WP`](https://explorer.solana.com/address/D2ZASrM4yTmtn4Gd5NWMFNqh3f282a26ykqDcnh2Z2WP)
- Global config: [`GeWbbXMuaZ9grRZ4LqM4AgQuLb6GXLXXBHYLNPYqnjdj`](https://explorer.solana.com/address/GeWbbXMuaZ9grRZ4LqM4AgQuLb6GXLXXBHYLNPYqnjdj)
- ProgramData: [`pW8Qpk146HxCZRkiGciQ7Hu81z6XcMWwJtyaKRheytn`](https://explorer.solana.com/address/pW8Qpk146HxCZRkiGciQ7Hu81z6XcMWwJtyaKRheytn)
- Config admin and upgrade authority at finalized slot **484,756,926**: [`EJgmPj78u5NzuhkXVtXpsEk82Cgoo7rawfMGVkJVu597`](https://explorer.solana.com/address/EJgmPj78u5NzuhkXVtXpsEk82Cgoo7rawfMGVkJVu597)

The [contribution upgrade transaction](https://explorer.solana.com/tx/34NJKPTx3zqNJpci4VgmbZtj5j2ZPzpCEuLpDRmstdfoee9Mdu2JDraoZH5H7EdfXyGy4h3mAb4Wj9Uw3QgBzTMv) succeeded at slot **484,751,319**, matching the ProgramData upgrade slot at that snapshot. This confirms a loader upgrade to this address, **not** that the deployed bytes match this source. Check current accounts for later changes.

## Source and checks

Start with the [Anchor instructions](programs/syrup-pools/src/lib.rs), [public IDL](app/src/idl/syrup_pools.json), [frontend client](app/src/lib/chain.ts), [TVL function](netlify/functions/lib/tvl-compute.mjs) and [compiled-program checks](program-test-smoke/src/main.rs).

On December 22, 2026, one Rust program-ID test and 33 in-process SBF smoke checks passed locally. The frontend type-check and build passed with a bundle-size warning. **None of the nine validator tests ran.** See [environment, commands and limits](docs/development.md). These checks are not a security audit or proof of mainnet equivalence.
