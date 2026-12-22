$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "Building syrup_pools for the in-process test runtime (SBF arch v0)..."
cargo-build-sbf --manifest-path programs/syrup-pools/Cargo.toml --sbf-out-dir target/deploy --arch v0
if ($LASTEXITCODE -ne 0) { throw "Program build failed" }

Write-Host "Running program-test suite..."
$env:RUST_MIN_STACK = "33554432"
Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue
cargo run --manifest-path program-test-smoke/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw "Program tests failed" }

Write-Host "Program tests passed."
Write-Host "Note: solana-test-validator cannot start on this Windows machine (privilege 1314 / genesis extract). The TypeScript Anchor suite in tests/syrup-pools.ts is kept for environments where a local validator can boot."
