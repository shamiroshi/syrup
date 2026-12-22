import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  compoundPool,
  fetchConfig,
  fetchPools,
  fetchPosition,
  contributePoolRewards,
  fundPoolRewards,
  getConnection,
  harvestPool,
  stakeTokens,
  unstakeTokens,
  withdrawOfficialSurplus,
  type PoolView,
} from "../lib/chain";
import { APR_FORMULA, estimateApr } from "../lib/apr";
import { formatAmount, formatTimeLeft, toRaw } from "../lib/format";
import { liveCompounded, pendingRewards } from "../lib/pending";
import { friendlyError } from "../lib/errors";
import { TokenLogo } from "../components/TokenLogo";

export function PoolDetailPage() {
  const { poolId } = useParams();
  const wallet = useWallet();
  const [pool, setPool] = useState<PoolView | null>(null);
  const [amount, setAmount] = useState("");
  const [fundAmount, setFundAmount] = useState("");
  const [contributeAmount, setContributeAmount] = useState("");
  const [extendDays, setExtendDays] = useState("0");
  const [surplus, setSurplus] = useState("");
  const [stake, setStake] = useState(0n);
  const [debt, setDebt] = useState(0n);
  const [admin, setAdmin] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  async function reload() {
    const connection = getConnection();
    const pools = await fetchPools(connection);
    const found = pools.find((item) => item.poolId === Number(poolId)) || null;
    setPool(found);
    const config = await fetchConfig(connection);
    setAdmin(config?.admin?.toBase58?.() || "");
    if (found && wallet.publicKey) {
      const pos = await fetchPosition(connection, found.address, wallet.publicKey);
      setStake(pos?.amount || 0n);
      setDebt(pos?.rewardDebt || 0n);
    } else {
      setStake(0n);
      setDebt(0n);
    }
    setLoaded(true);
  }

  useEffect(() => {
    setLoaded(false);
    reload().catch((err) => {
      setError(friendlyError(err, "This pool could not be loaded right now."));
      setLoaded(true);
    });
    const id = setInterval(() => {
      reload().catch(() => undefined);
    }, 8000);
    return () => clearInterval(id);
  }, [poolId, wallet.publicKey]);

  const pending = useMemo(() => (pool ? pendingRewards(stake, pool.accRewardPerShare, debt) : 0n), [pool, stake, debt]);
  const live = pool ? liveCompounded(stake, pending, pool.autoCompound) : 0n;
  const apr = pool
    ? estimateApr({
        rewardPerSecond: Number(pool.rewardPerSecond),
        rewardDecimals: pool.rewardDecimals,
        totalStaked: Number(pool.totalStaked),
        stakeDecimals: pool.stakeDecimals,
      })
    : null;
  const isAdmin = Boolean(wallet.publicKey && admin && wallet.publicKey.toBase58() === admin);
  const committed = pool ? pool.rewardFunded - pool.rewardPaidOut : 0n;
  const surplusAvailable = pool ? (pool.rewardVaultAmount > committed ? pool.rewardVaultAmount - committed : 0n) : 0n;

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus(label);
    try {
      await fn();
      await reload();
      setStatus("Confirmed");
    } catch (err) {
      setError(friendlyError(err, "The transaction could not be completed."));
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  if (!pool) {
    return (
      <div className="empty">
        {error || (loaded ? "This pool could not be found." : "Loading pool...")}
      </div>
    );
  }

  const ended = pool.endTime <= Math.floor(Date.now() / 1000);

  return (
    <>
      <section className="hero">
        <h1>{pool.isOfficial ? "The Syrup pool" : pool.name || "Community pool"}</h1>
        <p>
          Stake {pool.stakeSymbol}, earn {pool.rewardSymbol}. Withdraw at any moment. Pending rewards settle in the same
          stake or unstake action.
        </p>
      </section>

      <article className="card">
        <div className="card-head">
          <div>
            <div className="token-stack">
              <TokenLogo mint={pool.stakeMint.toBase58()} symbol={pool.stakeSymbol} />
              <TokenLogo mint={pool.rewardMint.toBase58()} symbol={pool.rewardSymbol} reward />
            </div>
            <h3>
              {pool.stakeSymbol} → {pool.rewardSymbol}
            </h3>
            <div className="sub">{pool.autoCompound ? "Auto-compounding" : "Manual harvest"}</div>
          </div>
          <div className="apr-block">
            <div className="label">Estimated APR</div>
            <div className="apr">{apr == null ? "—" : `${apr.toFixed(2)}%`}</div>
          </div>
        </div>
        <div className="card-body">
          <div className="stat-row"><span className="sub">Total staked</span><strong>{formatAmount(pool.totalStaked, pool.stakeDecimals)} {pool.stakeSymbol}</strong></div>
          <div className="stat-row"><span className="sub">Funded rewards</span><strong>{formatAmount(pool.rewardFunded, pool.rewardDecimals)} {pool.rewardSymbol}</strong></div>
          <div className="stat-row"><span className="sub">Reward vault</span><strong>{formatAmount(pool.rewardVaultAmount, pool.rewardDecimals)}</strong></div>
          <div className="stat-row"><span className="sub">Ends</span><strong>{formatTimeLeft(pool.endTime)}</strong></div>
          <div className="stat-row"><span className="sub">Your stake</span><strong>{formatAmount(stake, pool.stakeDecimals)}</strong></div>
          <div className="stat-row"><span className="sub">Pending rewards</span><strong>{formatAmount(pending, pool.rewardDecimals)}</strong></div>
          {pool.autoCompound && (
            <div className="stat-row"><span className="sub">Live compounding balance</span><strong>{formatAmount(live, pool.stakeDecimals)}</strong></div>
          )}
          <p className="sub">{APR_FORMULA}</p>
        </div>
      </article>

      <article className="card" style={{ marginTop: 16 }}>
        <div className="card-body form">
          <label>
            Amount
            <input className="amount-input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
          </label>
          <div className="actions">
            <button
              className="btn"
              disabled={!wallet.connected || busy || ended || !amount}
              onClick={() =>
                run("Staking...", () =>
                  stakeTokens({
                    connection: getConnection(),
                    wallet,
                    pool,
                    amount: toRaw(amount, pool.stakeDecimals),
                  })
                )
              }
            >
              Stake
            </button>
            <button
              className="btn secondary"
              disabled={!wallet.connected || busy || stake === 0n || !amount}
              onClick={() =>
                run("Unstaking...", () =>
                  unstakeTokens({
                    connection: getConnection(),
                    wallet,
                    pool,
                    amount: toRaw(amount, pool.stakeDecimals),
                  })
                )
              }
            >
              Unstake
            </button>
            <button
              className="btn secondary"
              disabled={!wallet.connected || busy || stake === 0n}
              onClick={() => run("Unstaking...", () => unstakeTokens({ connection: getConnection(), wallet, pool, amount: "all" }))}
            >
              Unstake all
            </button>
            {pool.autoCompound ? (
              <button className="btn ghost" disabled={!wallet.connected || busy || pending === 0n} onClick={() => run("Compounding...", () => compoundPool(getConnection(), wallet, pool))}>
                Compound
              </button>
            ) : (
              <button className="btn ghost" disabled={!wallet.connected || busy || pending === 0n} onClick={() => run("Harvesting...", () => harvestPool(getConnection(), wallet, pool))}>
                Harvest
              </button>
            )}
          </div>
          {!wallet.connected && <div className="notice">Connect a wallet to stake, unstake, harvest, or compound.</div>}
          {ended && <div className="warn">Rewards have ended. You can still unstake your tokens.</div>}
        </div>
      </article>

      <article className="card" style={{ marginTop: 16 }}>
        <div className="card-body form">
          <h3>Contribute</h3>
          <div className="token-stack">
            <TokenLogo mint={pool.rewardMint.toBase58()} symbol={pool.rewardSymbol} reward />
          </div>
          <div className="warn">
            Contributed {pool.rewardSymbol} cannot be taken back. Anyone can add this pool&apos;s reward token. Those
            tokens stay in the pool and stream to stakers. Contributing does not extend the pool or change its settings.
          </div>
          <label>
            Amount of {pool.rewardSymbol}
            <input
              className="amount-input"
              value={contributeAmount}
              onChange={(e) => setContributeAmount(e.target.value)}
              placeholder="0.0"
            />
          </label>
          <button
            className="btn"
            disabled={!wallet.connected || busy || ended || !contributeAmount}
            onClick={() =>
              run("Contributing...", () =>
                contributePoolRewards({
                  connection: getConnection(),
                  wallet,
                  pool,
                  amount: toRaw(contributeAmount, pool.rewardDecimals),
                })
              )
            }
          >
            Contribute
          </button>
          {!wallet.connected && <div className="notice">Connect a wallet to contribute reward tokens.</div>}
          {ended && (
            <div className="notice">
              This pool has ended. A contribution cannot restart rewards. The creator or admin must extend the duration
              first.
            </div>
          )}
        </div>
      </article>

      {!pool.isOfficial && (
        <article className="card" style={{ marginTop: 16 }}>
          <div className="card-body form">
            <h3>Add rewards</h3>
            <div className="warn">
              Community pool creators can only add tokens. Deposited rewards cannot be removed, clawed back, or rescued.
            </div>
            <label>
              Top-up amount
              <input value={fundAmount} onChange={(e) => setFundAmount(e.target.value)} />
            </label>
            <label>
              Extend days
              <input value={extendDays} onChange={(e) => setExtendDays(e.target.value)} />
            </label>
            <button
              className="btn"
              disabled={!wallet.connected || busy || wallet.publicKey?.toBase58() !== pool.creator.toBase58()}
              onClick={() =>
                run("Funding...", () =>
                  fundPoolRewards({
                    connection: getConnection(),
                    wallet,
                    pool,
                    amount: fundAmount ? toRaw(fundAmount, pool.rewardDecimals) : 0n,
                    extendSeconds: Math.max(0, Number(extendDays) || 0) * 86400,
                  })
                )
              }
            >
              Add rewards
            </button>
          </div>
        </article>
      )}

      {pool.isOfficial && isAdmin && (
        <article className="card" style={{ marginTop: 16 }}>
          <div className="card-body form">
            <h3>Official pool owner controls</h3>
            <p className="sub">
              Surplus available: {formatAmount(surplusAvailable, pool.rewardDecimals)} SYRUP.
            </p>
            <label>
              Add SYRUP
              <input value={fundAmount} onChange={(e) => setFundAmount(e.target.value)} />
            </label>
            <button
              className="btn"
              disabled={!wallet.connected || busy || !fundAmount}
              onClick={() =>
                run("Adding SYRUP...", () =>
                  fundPoolRewards({
                    connection: getConnection(),
                    wallet,
                    pool,
                    amount: toRaw(fundAmount, pool.rewardDecimals),
                    extendSeconds: Math.max(0, Number(extendDays) || 0) * 86400,
                  })
                )
              }
            >
              Add SYRUP
            </button>
            <label>
              Remove surplus SYRUP
              <input value={surplus} onChange={(e) => setSurplus(e.target.value)} />
            </label>
            <button
              className="btn secondary"
              disabled={!wallet.connected || busy}
              onClick={() =>
                run("Removing surplus...", () =>
                  withdrawOfficialSurplus({
                    connection: getConnection(),
                    wallet,
                    pool,
                    amount: surplus ? toRaw(surplus, pool.rewardDecimals) : "all",
                  })
                )
              }
            >
              Remove surplus
            </button>
          </div>
        </article>
      )}

      {status && <div className="notice">{status}</div>}
      {error && <div className="error">{error}</div>}
    </>
  );
}
