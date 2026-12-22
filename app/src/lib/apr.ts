export function estimateApr(params: {
  rewardPerSecond: number;
  rewardDecimals: number;
  totalStaked: number;
  stakeDecimals: number;
}): number | null {
  const { rewardPerSecond, rewardDecimals, totalStaked, stakeDecimals } = params;
  if (totalStaked <= 0 || rewardPerSecond <= 0) return null;
  const yearlyRewards = (rewardPerSecond / 10 ** rewardDecimals) * 365 * 24 * 60 * 60;
  const tvl = totalStaked / 10 ** stakeDecimals;
  if (tvl <= 0) return null;
  return (yearlyRewards / tvl) * 100;
}

export const APR_FORMULA =
  "Estimated APR is the yearly reward rate divided by the tokens currently staked. It changes as more tokens are staked. It is not a promised return, and token prices are not included.";
