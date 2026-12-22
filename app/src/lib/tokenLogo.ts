import { PublicKey } from "@solana/web3.js";
import { SYRUP_CA, configuredSyrupMint } from "../config";
import { fetchMintMetadataUri, getTokenConnection } from "./chain";
import { isMintAddress } from "./tokenSearch";

const IPFS_GATEWAYS = [
  "https://gateway.pinata.cloud/ipfs/",
  "https://ipfs.filebase.io/ipfs/",
  "https://4everland.io/ipfs/",
  "https://w3s.link/ipfs/",
  "https://dweb.link/ipfs/",
  "https://ipfs.io/ipfs/",
];

const ARWEAVE_GATEWAYS = ["https://arweave.net/", "https://ar-io.net/"];

const JUPITER_SEARCH = [
  "https://lite-api.jup.ag/tokens/v2/search?query=",
  "https://api.jup.ag/tokens/v2/search?query=",
];

type MetadataJson = {
  image?: unknown;
  image_url?: unknown;
  logoURI?: unknown;
  logoUri?: unknown;
  properties?: {
    image?: unknown;
    files?: Array<{ uri?: unknown; type?: unknown }>;
  };
};

const cache = new Map<string, Promise<string[]>>();

function uniqueUrls(urls: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    const value = url?.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function ipfsPath(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("ipfs://")) {
    return trimmed.slice("ipfs://".length).replace(/^ipfs\//, "");
  }
  try {
    const url = new URL(trimmed);
    const marker = "/ipfs/";
    const index = url.pathname.indexOf(marker);
    if (index >= 0) {
      return `${url.pathname.slice(index + marker.length)}${url.search}`;
    }
    if (url.hostname.endsWith(".ipfs.dweb.link") || url.hostname.includes(".ipfs.")) {
      const cid = url.hostname.split(".ipfs.")[0];
      if (cid) return `${cid}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
    }
  } catch {
    return null;
  }
  return null;
}

function arweaveId(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("ar://")) return trimmed.slice("ar://".length).replace(/^\/+/, "");
  try {
    const url = new URL(trimmed);
    if (url.hostname === "arweave.net" || url.hostname.endsWith(".arweave.net") || url.hostname === "ar-io.net") {
      return url.pathname.replace(/^\/+/, "") + url.search;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveAssetUrls(uri: string): string[] {
  const trimmed = uri.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("data:image/")) return [trimmed];
  const ipfs = ipfsPath(trimmed);
  if (ipfs) return uniqueUrls(IPFS_GATEWAYS.map((gateway) => `${gateway}${ipfs}`));
  const arweave = arweaveId(trimmed);
  if (arweave) return uniqueUrls(ARWEAVE_GATEWAYS.map((gateway) => `${gateway}${arweave}`));
  if (/^https?:\/\//i.test(trimmed)) return [trimmed];
  return [];
}

function asImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function imageFromMetadata(json: MetadataJson): string | null {
  const files = json.properties?.files || [];
  const fileImage = files.find((file) => typeof file?.type === "string" && String(file.type).startsWith("image/"))?.uri;
  return (
    asImageUrl(json.image) ||
    asImageUrl(json.image_url) ||
    asImageUrl(json.logoURI) ||
    asImageUrl(json.logoUri) ||
    asImageUrl(json.properties?.image) ||
    asImageUrl(fileImage) ||
    asImageUrl(files[0]?.uri)
  );
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json,image/*,*/*" },
    });
  } finally {
    window.clearTimeout(timer);
  }
}

async function imageFromMetadataUri(uri: string): Promise<string[]> {
  for (const candidate of resolveAssetUrls(uri)) {
    try {
      const response = await fetchWithTimeout(candidate);
      if (!response.ok) continue;
      const type = (response.headers.get("content-type") || "").toLowerCase();
      if (type.startsWith("image/")) return resolveAssetUrls(candidate);
      const text = await response.text();
      const json = JSON.parse(text) as MetadataJson;
      const image = imageFromMetadata(json);
      if (image) return resolveAssetUrls(image);
    } catch {
      // Try the next gateway or source.
    }
  }
  return [];
}

async function imageFromJupiter(mint: string): Promise<string[]> {
  for (const base of JUPITER_SEARCH) {
    try {
      const response = await fetchWithTimeout(`${base}${encodeURIComponent(mint)}`);
      if (!response.ok) continue;
      const data = (await response.json()) as Array<{ id?: string; icon?: string }>;
      if (!Array.isArray(data)) continue;
      const hit = data.find((item) => item.id === mint) || data[0];
      if (hit?.icon) return resolveAssetUrls(hit.icon);
    } catch {
      // Try the next Jupiter host.
    }
  }
  return [];
}

async function imageFromDexScreener(mint: string): Promise<string[]> {
  try {
    const response = await fetchWithTimeout(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`);
    if (!response.ok) return [];
    const data = (await response.json()) as Array<{
      chainId?: string;
      baseToken?: { address?: string };
      quoteToken?: { address?: string };
      info?: { imageUrl?: string };
    }>;
    if (!Array.isArray(data)) return [];
    for (const pair of data) {
      if (pair.chainId && pair.chainId !== "solana") continue;
      const image = pair.info?.imageUrl?.trim();
      if (!image) continue;
      const base = pair.baseToken?.address;
      const quote = pair.quoteToken?.address;
      if (base === mint || quote === mint) return resolveAssetUrls(image);
    }
  } catch {
    return [];
  }
  return [];
}

function officialFallback(mint: string): string[] {
  const configured = configuredSyrupMint()?.toBase58();
  if (mint === SYRUP_CA || mint === configured) return ["/assets/logo.png"];
  return [];
}

async function lookupLogoUrls(mint: string): Promise<string[]> {
  const urls: string[] = [];
  try {
    const metadataUri = await fetchMintMetadataUri(getTokenConnection(), new PublicKey(mint));
    if (metadataUri) urls.push(...(await imageFromMetadataUri(metadataUri)));
  } catch {
    // Continue with off-chain token lists.
  }
  urls.push(...(await imageFromJupiter(mint)));
  urls.push(...(await imageFromDexScreener(mint)));
  urls.push(...officialFallback(mint));
  return uniqueUrls(urls);
}

export function fetchTokenLogoUrls(mint: string): Promise<string[]> {
  const key = mint.trim();
  if (!isMintAddress(key)) return Promise.resolve([]);
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = lookupLogoUrls(key).catch(() => officialFallback(key));
  cache.set(key, pending);
  return pending;
}
