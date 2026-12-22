import { DEFAULT_PUBKEY, bs58Encode, findProgramAddress } from "./solana.mjs";

const PROGRAM_ID = process.env.SYRUP_PROGRAM_ID || "14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE";
const SYRUP_MINT = process.env.SYRUP_MINT || "R5cJa46bYHMYrX1uCapJoHths1Y5Pd1uDtxbYZSyrUp";
const PUBLIC_FALLBACK_RPC = "https://solana-rpc.publicnode.com";
const JUPITER_SEARCH = [
  "https://lite-api.jup.ag/tokens/v2/search?query=",
  "https://api.jup.ag/tokens/v2/search?query=",
];
const MIN_DEX_LIQUIDITY_USD = 50;
const CACHE_MS = 20_000;

const CONFIG_DISCRIMINATOR = Buffer.from([149, 8, 156, 202, 160, 252, 176, 217]);
const POOL_DISCRIMINATOR = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);

let cache = null;
let inflight = null;

function rpcUrl() {
  return process.env.SOLANA_RPC_URL || process.env.RPC_URL || PUBLIC_FALLBACK_RPC;
}

function u64le(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}

function configPda() {
  return findProgramAddress([Buffer.from("config")], PROGRAM_ID);
}

function poolPda(poolId) {
  return findProgramAddress([Buffer.from("pool"), u64le(poolId)], PROGRAM_ID);
}

function decodeName(bytes) {
  const end = bytes.indexOf(0);
  return Buffer.from(end >= 0 ? bytes.subarray(0, end) : bytes).toString("utf8").trim();
}

function decodeConfig(data) {
  const buf = Buffer.from(data);
  if (buf.length < 161 || !buf.subarray(0, 8).equals(CONFIG_DISCRIMINATOR)) {
    throw new Error("Config account is missing or invalid");
  }
  // disc 8 + admin 32 + syrup_mint 32 + treasury 32 + fees 16 + paused 1 = 121
  return {
    poolCount: Number(buf.readBigUInt64LE(121)),
    officialPool: bs58Encode(buf.subarray(129, 161)),
  };
}

function decodePool(data) {
  const buf = Buffer.from(data);
  if (buf.length < 357 || !buf.subarray(0, 8).equals(POOL_DISCRIMINATOR)) return null;
  return {
    poolId: Number(buf.readBigUInt64LE(8)),
    stakeMint: bs58Encode(buf.subarray(48, 80)),
    rewardMint: bs58Encode(buf.subarray(80, 112)),
    stakeVault: bs58Encode(buf.subarray(112, 144)),
    rewardVault: bs58Encode(buf.subarray(144, 176)),
    totalStaked: buf.readBigUInt64LE(241),
    isOfficial: buf[322] === 1,
    name: decodeName(buf.subarray(325, 357)),
  };
}

function tokenAmount(data) {
  const buf = Buffer.from(data);
  if (buf.length < 72) return 0n;
  return buf.readBigUInt64LE(64);
}

function mintDecimals(data) {
  const buf = Buffer.from(data);
  if (buf.length < 45) return 6;
  return buf[44];
}

function fromRaw(amount, decimals) {
  const raw = typeof amount === "bigint" ? amount : BigInt(amount);
  const base = 10n ** BigInt(decimals);
  return Number(raw / base) + Number(raw % base) / Number(base);
}

function formatAmount(amount, decimals, digits = 4) {
  const value = fromRaw(amount, decimals);
  if (!Number.isFinite(value)) return "0";
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function formatUsdAmount(value) {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "$0";
  const abs = Math.abs(value);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: abs >= 1 ? 2 : 0,
    maximumFractionDigits: digits,
  });
}

async function rpc(method, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(rpcUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`RPC ${method} failed (${response.status})`);
    const json = await response.json();
    if (json.error) throw new Error(`RPC ${method} failed`);
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

async function getAccounts(addresses) {
  if (!addresses.length) return [];
  const chunks = [];
  for (let i = 0; i < addresses.length; i += 100) chunks.push(addresses.slice(i, i + 100));
  const out = [];
  for (const chunk of chunks) {
    const result = await rpc("getMultipleAccounts", [chunk, { encoding: "base64", commitment: "confirmed" }]);
    for (const account of result.value || []) {
      if (!account) {
        out.push(null);
        continue;
      }
      out.push({
        owner: account.owner,
        data: Buffer.from(account.data[0], "base64"),
      });
    }
  }
  return out;
}

function positiveUsd(value) {
  const usd = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return usd;
}

async function fetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Price lookup failed (${response.status})`);
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function pricesFromJupiterBatch(mints) {
  const out = new Map();
  if (!mints.length) return out;
  const hosts = ["https://lite-api.jup.ag/price/v3?ids=", "https://api.jup.ag/price/v3?ids="];
  for (const base of hosts) {
    try {
      const data = await fetchJson(`${base}${mints.map(encodeURIComponent).join(",")}`);
      if (!data || typeof data !== "object") continue;
      for (const mint of mints) {
        const hit = data[mint];
        const usd = positiveUsd(hit?.usdPrice);
        if (!usd) continue;
        const liquidity = Number(hit?.liquidity);
        if (Number.isFinite(liquidity) && liquidity <= 0) continue;
        out.set(mint, {
          mint,
          usd,
          source: "jupiter",
          symbol: mint === SYRUP_MINT ? "SYRUP" : "",
          decimals: typeof hit?.decimals === "number" ? hit.decimals : undefined,
        });
      }
      if (out.size) return out;
    } catch {
      // Try the next Jupiter price host.
    }
  }
  return out;
}

async function priceFromJupiter(mint) {
  for (const base of JUPITER_SEARCH) {
    try {
      const data = await fetchJson(`${base}${encodeURIComponent(mint)}`);
      if (!Array.isArray(data)) continue;
      const hit = data.find((item) => item && item.id === mint);
      const usd = positiveUsd(hit?.usdPrice);
      if (!usd) continue;
      const liquidity = Number(hit?.liquidity);
      if (Number.isFinite(liquidity) && liquidity <= 0) continue;
      return {
        mint,
        usd,
        source: "jupiter",
        symbol: typeof hit?.symbol === "string" ? hit.symbol.trim() : "",
        decimals: typeof hit?.decimals === "number" ? hit.decimals : undefined,
      };
    } catch {
      // Try the next Jupiter host.
    }
  }
  return null;
}

async function priceFromDexScreener(mint) {
  try {
    const data = await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`);
    if (!Array.isArray(data)) return null;
    const pairs = data
      .filter((pair) => pair && typeof pair === "object")
      .filter((pair) => (!pair.chainId || pair.chainId === "solana") && pair.baseToken?.address === mint);
    pairs.sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0));
    for (const pair of pairs) {
      const usd = positiveUsd(pair.priceUsd);
      if (!usd) continue;
      const liquidity = Number(pair.liquidity?.usd);
      if (Number.isFinite(liquidity) && liquidity < MIN_DEX_LIQUIDITY_USD) continue;
      if (!Number.isFinite(liquidity) && pairs.length > 1) continue;
      return {
        mint,
        usd,
        source: "dexscreener",
        symbol: pair.baseToken?.symbol?.trim() || "",
      };
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchMarketPrice(mint) {
  return (await priceFromJupiter(mint)) || (await priceFromDexScreener(mint));
}

function symbolFor(mint, hinted, price) {
  if (mint === SYRUP_MINT) return "SYRUP";
  return price?.symbol || hinted || mint.slice(0, 4);
}

async function computeTvl() {
  const started = Date.now();
  const configAccount = (await getAccounts([configPda()]))[0];
  if (!configAccount) throw new Error("Syrup config account was not found");
  const config = decodeConfig(configAccount.data);
  const poolAddresses = [];
  for (let poolId = 0; poolId < config.poolCount; poolId++) {
    poolAddresses.push(poolPda(poolId));
  }
  if (config.officialPool && config.officialPool !== DEFAULT_PUBKEY && !poolAddresses.includes(config.officialPool)) {
    poolAddresses.push(config.officialPool);
  }

  const poolAccounts = await getAccounts(poolAddresses);
  const pools = [];
  for (const account of poolAccounts) {
    if (!account) continue;
    const pool = decodePool(account.data);
    if (pool) pools.push(pool);
  }
  if (config.poolCount > 0 && pools.length === 0) {
    throw new Error("Pool vaults could not be loaded from chain");
  }

  const vaultAddresses = [];
  const mintAddresses = new Set();
  for (const pool of pools) {
    vaultAddresses.push(pool.stakeVault, pool.rewardVault);
    mintAddresses.add(pool.stakeMint);
    mintAddresses.add(pool.rewardMint);
  }
  const uniqueMints = [...mintAddresses];
  const [vaultAccounts, mintAccounts] = await Promise.all([
    getAccounts(vaultAddresses),
    getAccounts(uniqueMints),
  ]);

  const mintMeta = new Map();
  uniqueMints.forEach((mint, index) => {
    const account = mintAccounts[index];
    mintMeta.set(mint, {
      decimals: account ? mintDecimals(account.data) : 6,
    });
  });

  const prices = await pricesFromJupiterBatch(uniqueMints);
  await Promise.all(
    uniqueMints.map(async (mint) => {
      if (!prices.has(mint)) {
        const price = await fetchMarketPrice(mint);
        if (price) prices.set(mint, price);
      }
      const current = prices.get(mint);
      if (current && !current.symbol) {
        const detailed = await priceFromJupiter(mint);
        if (detailed?.symbol) current.symbol = detailed.symbol;
      }
    })
  );

  const vaults = [];
  let vaultIndex = 0;
  for (const pool of pools) {
    for (const kind of ["stake", "reward"]) {
      const vault = kind === "stake" ? pool.stakeVault : pool.rewardVault;
      const mint = kind === "stake" ? pool.stakeMint : pool.rewardMint;
      const account = vaultAccounts[vaultIndex++];
      const raw = account ? tokenAmount(account.data) : 0n;
      const decimals = mintMeta.get(mint)?.decimals ?? 6;
      const price = prices.get(mint) || null;
      const amount = fromRaw(raw, decimals);
      const usd = price ? amount * price.usd : null;
      vaults.push({
        poolId: pool.poolId,
        poolName: pool.isOfficial ? "Syrup pool" : pool.name || `Pool ${pool.poolId}`,
        official: pool.isOfficial,
        kind,
        vault,
        mint,
        symbol: symbolFor(mint, mint === SYRUP_MINT ? "SYRUP" : "", price),
        rawAmount: raw.toString(),
        amount,
        decimals,
        priceUsd: price?.usd ?? null,
        priceSource: price?.source ?? null,
        usd,
      });
    }
  }

  const unpricedMap = new Map();
  let pricedUsd = 0;
  const sources = new Set();
  for (const vault of vaults) {
    if (vault.rawAmount === "0") continue;
    if (vault.usd == null) {
      const current = unpricedMap.get(vault.mint) || {
        mint: vault.mint,
        symbol: vault.symbol,
        amount: 0,
        decimals: vault.decimals,
        vaults: [],
      };
      current.amount += vault.amount;
      current.vaults.push(vault.vault);
      unpricedMap.set(vault.mint, current);
      continue;
    }
    pricedUsd += vault.usd;
    if (vault.priceSource) sources.add(vault.priceSource === "jupiter" ? "Jupiter" : "DexScreener");
  }

  const unpriced = [...unpricedMap.values()];
  const nothingHeld = vaults.every((vault) => vault.rawAmount === "0");
  let displayValue = formatUsdAmount(nothingHeld ? 0 : pricedUsd);
  if (!nothingHeld && pricedUsd === 0 && unpriced.length > 0) {
    displayValue = unpriced.map((item) => `${formatAmount(item.amount, item.decimals)} ${item.symbol}`).join(" + ");
  }

  return {
    definition: "USD value of all tokens currently held in Syrup pool stake vaults and reward vaults.",
    pricedUsd: nothingHeld ? 0 : pricedUsd,
    displayValue: nothingHeld ? "$0" : displayValue,
    hasUnpriced: unpriced.length > 0,
    nothingHeld,
    unpriced,
    vaults,
    priceSources: [...sources],
    poolCount: pools.length,
    computedAt: new Date().toISOString(),
    computeMs: Date.now() - started,
    cacheTtlMs: CACHE_MS,
  };
}

async function refreshTvl() {
  if (inflight) return inflight;
  inflight = computeTvl()
    .then((snapshot) => {
      cache = { snapshot, storedAt: Date.now() };
      return snapshot;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function getTvlSnapshot() {
  const now = Date.now();
  if (cache && now - cache.storedAt < CACHE_MS) {
    return { ...cache.snapshot, cached: true, cacheAgeMs: now - cache.storedAt };
  }
  if (cache) {
    refreshTvl().catch(() => undefined);
    return { ...cache.snapshot, cached: true, stale: true, cacheAgeMs: now - cache.storedAt };
  }
  const snapshot = await refreshTvl();
  return { ...snapshot, cached: false, cacheAgeMs: 0 };
}

export { CACHE_MS };
