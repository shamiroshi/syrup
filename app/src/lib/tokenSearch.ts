import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../config";

export type TokenSearchHit = {
  mint: string;
  name: string;
  symbol: string;
  decimals?: number;
  icon?: string;
  kind?: "spl" | "token-2022";
};

type JupiterToken = {
  id?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  icon?: string;
  tokenProgram?: string;
  tags?: string[];
};

type DexPair = {
  chainId?: string;
  baseToken?: { address?: string; name?: string; symbol?: string };
  quoteToken?: { address?: string; name?: string; symbol?: string };
  info?: { imageUrl?: string };
};

const JUPITER_SEARCH = [
  "https://lite-api.jup.ag/tokens/v2/search?query=",
  "https://api.jup.ag/tokens/v2/search?query=",
];

const cache = new Map<string, TokenSearchHit[]>();

export function isMintAddress(value: string): boolean {
  const raw = value.trim();
  if (!raw || raw.length < 32 || raw.length > 44) return false;
  try {
    return new PublicKey(raw).toBase58() === raw;
  } catch {
    return false;
  }
}

export function tokenKindFromProgram(program?: string): "spl" | "token-2022" | undefined {
  if (!program) return undefined;
  if (program === TOKEN_2022_PROGRAM_ID.toBase58()) return "token-2022";
  if (program === TOKEN_PROGRAM_ID.toBase58()) return "spl";
  return undefined;
}

function normalizeHit(token: JupiterToken): TokenSearchHit | null {
  const mint = token.id?.trim();
  if (!mint || !isMintAddress(mint)) return null;
  if (token.tags?.includes("banned")) return null;
  const symbol = (token.symbol || mint.slice(0, 4)).trim();
  const name = (token.name || symbol).trim();
  return {
    mint,
    name,
    symbol,
    decimals: typeof token.decimals === "number" ? token.decimals : undefined,
    icon: token.icon || undefined,
    kind: tokenKindFromProgram(token.tokenProgram),
  };
}

function uniqueHits(hits: TokenSearchHit[]): TokenSearchHit[] {
  const seen = new Set<string>();
  const out: TokenSearchHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.mint)) continue;
    seen.add(hit.mint);
    out.push(hit);
  }
  return out.slice(0, 12);
}

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Token search failed (${response.status})`);
  return response.json();
}

async function searchJupiter(query: string, signal?: AbortSignal): Promise<TokenSearchHit[]> {
  let lastError: unknown;
  for (const base of JUPITER_SEARCH) {
    try {
      const data = await fetchJson(`${base}${encodeURIComponent(query)}`, signal);
      if (!Array.isArray(data)) continue;
      return uniqueHits(data.map((item) => normalizeHit(item as JupiterToken)).filter((item): item is TokenSearchHit => Boolean(item)));
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Token search failed");
}

function hitsFromDexPairs(pairs: DexPair[], query: string): TokenSearchHit[] {
  const q = query.trim().toLowerCase();
  const hits: TokenSearchHit[] = [];
  for (const pair of pairs) {
    if (pair.chainId && pair.chainId !== "solana") continue;
    for (const token of [pair.baseToken, pair.quoteToken]) {
      const mint = token?.address?.trim();
      if (!mint || !isMintAddress(mint)) continue;
      const name = (token?.name || "").trim();
      const symbol = (token?.symbol || "").trim();
      if (!name && !symbol) continue;
      if (!isMintAddress(query) && q) {
        const hay = `${name} ${symbol} ${mint}`.toLowerCase();
        if (!hay.includes(q) && !name.toLowerCase().includes(q) && !symbol.toLowerCase().includes(q)) continue;
      }
      hits.push({
        mint,
        name: name || symbol,
        symbol: symbol || mint.slice(0, 4),
        icon: pair.baseToken?.address === mint ? pair.info?.imageUrl : undefined,
      });
    }
  }
  return uniqueHits(hits);
}

async function searchDexScreener(query: string, signal?: AbortSignal): Promise<TokenSearchHit[]> {
  if (isMintAddress(query)) {
    const data = await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(query)}`, signal);
    const pairs = Array.isArray(data) ? (data as DexPair[]) : [];
    const hits = hitsFromDexPairs(pairs, query);
    const exact = hits.filter((hit) => hit.mint === query);
    return exact.length ? exact : hits;
  }
  const data = (await fetchJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`, signal)) as {
    pairs?: DexPair[];
  };
  return hitsFromDexPairs(data.pairs || [], query);
}

export async function searchSolanaTokens(query: string, signal?: AbortSignal): Promise<TokenSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const cached = cache.get(q.toLowerCase());
  if (cached) return cached;
  let hits: TokenSearchHit[] = [];
  try {
    hits = await searchJupiter(q, signal);
  } catch (err) {
    if (signal?.aborted) throw err;
    hits = [];
  }
  if (!hits.length) {
    try {
      hits = await searchDexScreener(q, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  if (isMintAddress(q) && !hits.some((hit) => hit.mint === q)) {
    hits = [{ mint: q, name: "Contract address", symbol: q.slice(0, 4) }, ...hits];
  }
  cache.set(q.toLowerCase(), hits);
  return hits;
}

export async function lookupSolanaToken(mint: string, signal?: AbortSignal): Promise<TokenSearchHit | null> {
  if (!isMintAddress(mint)) return null;
  const hits = await searchSolanaTokens(mint, signal);
  return hits.find((hit) => hit.mint === mint) || hits[0] || null;
}
