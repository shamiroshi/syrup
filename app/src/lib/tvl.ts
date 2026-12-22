import { formatUsdAmount } from "./pricing";

export type UnpricedAsset = {
  mint: string;
  symbol: string;
  amount: number;
  decimals: number;
};

export type TvlVault = {
  poolId: number;
  poolName: string;
  kind: "stake" | "reward";
  vault: string;
  mint: string;
  symbol: string;
  amount: number;
  decimals: number;
  priceUsd: number | null;
  usd: number | null;
};

export type TvlSnapshot = {
  pricedUsd: number;
  hasUnpriced: boolean;
  nothingHeld: boolean;
  displayValue: string;
  unpriced: UnpricedAsset[];
  vaults: TvlVault[];
  priceSources: string[];
  cached: boolean;
  computedAt: string;
};

export async function loadTvlSnapshot(): Promise<TvlSnapshot> {
  const started = performance.now();
  const response = await fetch("/api/tvl", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("TVL endpoint failed");
  const data = (await response.json()) as TvlSnapshot & { error?: string };
  if (data.error) throw new Error(data.error);
  return {
    ...data,
    displayValue: data.displayValue || formatUsdAmount(data.pricedUsd || 0),
    loadMs: Math.round(performance.now() - started),
  } as TvlSnapshot;
}
