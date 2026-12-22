# Local build and test guide

Run from the repository root in a fresh checkout. No mainnet signing credentials or deployment are required for the Rust checks or frontend build. Do not use a funded wallet for development.

## Program

The Windows environment used Rust 1.100.1, Anchor CLI 0.31.1, Solana CLI 4.3.0 and `cargo-build-sbf` 4.4.0 (platform-tools v1.57). The [toolchain file](../rust-toolchain.toml) selects Windows MSVC stable, not a fixed compiler version. On other platforms select a native Rust toolchain explicitly, for example `RUSTUP_TOOLCHAIN=stable` in a Unix shell. Install the native compiler/linker and Solana SBF tools. The [workspace lockfile](../Cargo.lock) and [standalone smoke lockfile](../program-test-smoke/Cargo.lock) cover separate dependency graphs.

```powershell
cargo fetch --locked
cargo fetch --manifest-path program-test-smoke/Cargo.toml --locked
cargo test --workspace --locked --offline
powershell -ExecutionPolicy Bypass -File .\scripts\run-tests.ps1
```

Only use the PowerShell command after reviewing [the script](../scripts/run-tests.ps1). It builds **SBF v0** into `target/deploy` and runs [solana-program-test](../program-test-smoke/src/main.rs) in process. The first build can download toolchain components. The script is not a validator or mainnet test. To build **v3** separately, use a different output directory so the smoke build is not overwritten:

```powershell
cargo-build-sbf --manifest-path programs/syrup-pools/Cargo.toml --sbf-out-dir target/local-v3 --arch v3
```

Keep all generated binaries and keypairs out of version control. The [public IDL](../app/src/idl/syrup_pools.json) is included for the client; building the app does not require regenerating it.

## Web app

Use Node.js and npm. The [hosting config](../netlify.toml) requests Node 20; the local environment had Node 25.6.1. Install from the app lockfile.

```powershell
cd app
npm ci
npx tsc -b --force
npm run build
npm run dev
```

The defaults and [public sample](../app/.env.example) target **mainnet**. Opening a local page does not make transactions local. For a local validator, set `VITE_SOLANA_CLUSTER=localnet` and `VITE_RPC_URL=http://127.0.0.1:8899` in an ignored `app/.env.local` before starting Vite. Set `VITE_PROGRAM_ID` and `VITE_SYRUP_MINT` for that environment. Token metadata can still use mainnet unless `VITE_TOKEN_RPC_URL` is overridden. Browser settings are public; never put credentials into `VITE_*` or a browser RPC URL. Leave the optional local Helius override unset: the dev server can pass it to the browser.

Vite alone does not serve `/api/tvl`. The [function](../netlify/functions/tvl.mjs) needs a compatible functions runtime and the route in `netlify.toml`. Its settings (`SYRUP_PROGRAM_ID`, `SYRUP_MINT`, `SOLANA_RPC_URL` or `RPC_URL`) are independent of Vite and default to public mainnet settings. No hosting account is needed to compile the app.

## Optional Anchor validator suite

The [TypeScript tests](../tests/syrup-pools.ts) are included as source. The root npm manifest does **not** install a complete validator test environment. Unlike the smoke checks, this suite needs a running, fresh local validator with the program loaded at the declared address, a funded disposable local-test wallet and Anchor provider settings pointing only at localhost.

For an isolated test checkout, copy [Anchor.example.toml](../Anchor.example.toml) to the ignored `Anchor.toml`, supply a local test wallet path, and copy `app/src/idl/syrup_pools.json` to `target/idl/syrup_pools.json` (create the directory first). The tests import that generated path. Supply Anchor JS 0.31.1, web3.js 1.x, SPL Token JS, TypeScript, ts-mocha, Mocha, Chai and the types in [tsconfig.json](../tsconfig.json). The sample's test command assumes a compatible TypeScript module loader. This path is not pinned or validated end to end. No production keypair is included or needed.

## Recorded local results — December 22, 2026

- `cargo test --workspace --locked --offline`: **1 passed**, the program-ID check only. The smoke crate is outside the workspace.
- `scripts/run-tests.ps1`: **33/33** in-process checks passed on compiled SBF v0, including six contribution checks. Cases cover classic SPL, Token-2022, mixed pairs, community and official pools, burns, staking, reward settlement and withdrawal rules.
- Anchor TypeScript: **0/9 executed**. Windows validator startup failed extracting genesis with privilege error 1314. This is neither a pass nor nine failed assertions.
- Frontend `tsc -b --force` and `npm run build`: passed with a bundle-size warning. No automated frontend test suite was run or is included.
- A separate local v3 rebuild matched the workspace binary. That was a local-to-local comparison, not a comparison against mainnet. The v0 smoke checks did not execute the v3 binary.

These results describe the tested workspace at that time, not future commits or untested changes. They do not establish deployment equivalence, constitute an independent audit or rule out exploits.
