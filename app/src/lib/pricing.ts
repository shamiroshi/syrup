export const CREATE_POOL_USD = 100n;
export const USD_PRICE_SCALE = 100_000_000n;

const JUPITER_SEARCH = [
  "https://lite-api.jup.ag/tokens/v2/search?query=",
  "https://api.jup.ag/tokens/v2/search?query=",
];

const PRICE_CACHE_MS = 20_000;
const MIN_DEX_LIQUIDITY_USD = 50;

export type MarketUsdPrice = {
  mint: string;
  usd: number;
  source: "jupiter" | "dexscreener";
};

type CachedPrice = {
  at: number;
  value: MarketUsdPrice | null;
};

const priceCache = new Map<string, CachedPrice>();

/** Raw SYRUP worth $100 at the on-chain platform price. Matches the program. */
export function syrupRawForCreatePool(usdPriceE8: bigint, decimals: number): bigint {
  if (usdPriceE8 <= 0n) throw new Error("SYRUP price is not available");
  const tokenScale = 10n ** BigInt(decimals);
  const numerator = CREATE_POOL_USD * USD_PRICE_SCALE * tokenScale;
  return (numerator + usdPriceE8 - 1n) / usdPriceE8;
}

export function formatUsdPrice(usdPriceE8: bigint): string {
  const whole = usdPriceE8 / USD_PRICE_SCALE;
  const frac = usdPriceE8 % USD_PRICE_SCALE;
  const fracText = frac.toString().padStart(8, "0").replace(/0+$/, "");
  return fracText ? `${whole.toString()}.${fracText}` : whole.toString();
}

export function formatUsdAmount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "$0";
  const abs = Math.abs(value);
  const digits = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return value.toLocaleString(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: abs >= 1 ? 2 : 0,
    maximumFractionDigits: digits,
  });
}

function positiveUsd(value: unknown): number | null {
  const usd = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return usd;
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`Price lookup failed (${response.status})`);
    return response.json();
  } finally {
    window.clearTimeout(timer);
  }
}

async function priceFromJupiter(mint: string): Promise<MarketUsdPrice | null> {
  for (const base of JUPITER_SEARCH) {
    try {
      const data = await fetchJson(`${base}${encodeURIComponent(mint)}`);
      if (!Array.isArray(data)) continue;
      const hit = data.find((item) => item && typeof item === "object" && (item as { id?: string }).id === mint) as
        | { id?: string; usdPrice?: unknown; liquidity?: unknown }
        | undefined;
      const usd = positiveUsd(hit?.usdPrice);
      if (!usd) continue;
      const liquidity = Number(hit?.liquidity);
      if (Number.isFinite(liquidity) && liquidity <= 0) continue;
      return { mint, usd, source: "jupiter" };
    } catch {
      // Try the next Jupiter host.
    }
  }
  return null;
}

async function priceFromDexScreener(mint: string): Promise<MarketUsdPrice | null> {
  try {
    const data = await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`);
    if (!Array.isArray(data)) return null;
    const pairs = data
      .filter((pair) => pair && typeof pair === "object")
      .map((pair) => pair as {
        chainId?: string;
        priceUsd?: unknown;
        liquidity?: { usd?: unknown };
        baseToken?: { address?: string };
      })
      .filter((pair) => (!pair.chainId || pair.chainId === "solana") && pair.baseToken?.address === mint);
    pairs.sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0));
    for (const pair of pairs) {
      const usd = positiveUsd(pair.priceUsd);
      if (!usd) continue;
      const liquidity = Number(pair.liquidity?.usd);
      if (Number.isFinite(liquidity) && liquidity < MIN_DEX_LIQUIDITY_USD) continue;
      if (!Number.isFinite(liquidity) && pairs.length > 1) continue;
      return { mint, usd, source: "dexscreener" };
    }
  } catch {
    return null;
  }
  return null;
}

async function lookupMarketUsdPrice(mint: string): Promise<MarketUsdPrice | null> {
  const jupiter = await priceFromJupiter(mint);
  if (jupiter) return jupiter;
  return priceFromDexScreener(mint);
}

/** Live market USD price. Does not use the on-chain admin SYRUP burn price. */
export async function fetchMarketUsdPrice(mint: string): Promise<MarketUsdPrice | null> {
  const key = mint.trim();
  if (!key) return null;
  const cached = priceCache.get(key);
  if (cached && Date.now() - cached.at < PRICE_CACHE_MS) return cached.value;
  const value = await lookupMarketUsdPrice(key);
  priceCache.set(key, { at: Date.now(), value });
  return value;
}

export async function fetchMarketUsdPrices(mints: string[]): Promise<Map<string, MarketUsdPrice>> {
  const unique = [...new Set(mints.map((mint) => mint.trim()).filter(Boolean))];
  const entries = await Promise.all(unique.map(async (mint) => [mint, await fetchMarketUsdPrice(mint)] as const));
  const out = new Map<string, MarketUsdPrice>();
  for (const [mint, price] of entries) {
    if (price) out.set(mint, price);
  }
  return out;
}
