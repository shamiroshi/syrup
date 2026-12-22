const ACC_PRECISION = 1_000_000_000_000n;

export function pendingRewards(amount: bigint, accRewardPerShare: bigint, rewardDebt: bigint): bigint {
  const accrued = (amount * accRewardPerShare) / ACC_PRECISION;
  return accrued > rewardDebt ? accrued - rewardDebt : 0n;
}

export function liveCompounded(amount: bigint, pending: bigint, autoCompound: boolean): bigint {
  return autoCompound ? amount + pending : amount;
}
