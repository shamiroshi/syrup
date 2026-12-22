import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { fetchPools, fetchPosition, getConnection, type PoolView } from "../lib/chain";
import { estimateApr } from "../lib/apr";
import { formatAmount, formatTimeLeft } from "../lib/format";
import { pendingRewards } from "../lib/pending";
import { PillArt, SyrupLogo } from "../components/SyrupLogo";
import { SyrupCa } from "../components/SyrupCa";
import { TokenLogo } from "../components/TokenLogo";
import { TvlCounter } from "../components/TvlCounter";

type Filter = "live" | "finished" | "all";

export function PoolsPage() {
  const wallet = useWallet();
  const [pools, setPools] = useState<PoolView[]>([]);
  const [stakedOnly, setStakedOnly] = useState(false);
  const [filter, setFilter] = useState<Filter>("live");
  const [stakes, setStakes] = useState<Record<string, bigint>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const connection = getConnection();
    let cancelled = false;
    async function load() {
      try {
        const list = await fetchPools(connection);
        if (cancelled) return;
        setPools(list);
        setError("");
        if (wallet.publicKey) {
          const next: Record<string, bigint> = {};
          for (const pool of list) {
            const pos = await fetchPosition(connection, pool.address, wallet.publicKey);
            next[pool.address.toBase58()] = pos?.amount || 0n;
          }
          if (!cancelled) setStakes(next);
        } else {
          setStakes({});
        }
      } catch (err) {
        if (!cancelled) setError("Pools could not be loaded right now. Please try again later.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    const id = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [wallet.publicKey]);

  const now = Math.floor(Date.now() / 1000);
  const official = pools.find((pool) => pool.isOfficial);
  const community = useMemo(() => {
    return pools.filter((pool) => {
      if (pool.isOfficial) return false;
      const live = pool.endTime > now;
      if (filter === "live" && !live) return false;
      if (filter === "finished" && live) return false;
      if (stakedOnly && !(stakes[pool.address.toBase58()] > 0n)) return false;
      return true;
    });
  }, [pools, filter, stakedOnly, stakes, now]);

  return (
    <>
      <section className="hero hero-split">
        <div className="hero-copy">
          <SyrupLogo size={88} />
          <h1>
            Syrup <span className="gold">Automagically-compounding</span>
          </h1>
          <p>
          Stake one token, no LP required. Classic SPL tokens and Token-2022 tokens both work.
          Watch your stack grow, then withdraw at any moment.
          Community pools are permissionless. Creating a pool burns $100 worth of SYRUP. Deposited community rewards cannot be pulled back out.
          </p>
          <SyrupCa />
        </div>
        <PillArt className="hero-art" alt="" />
      </section>

      <TvlCounter />

      <h2 className="section-title">The Syrup pool</h2>
      <p className="sub official-lead">
        Official platform pool. Stake $SYRUP, earn $SYRUP.
      </p>
      {official ? (
        <div className="official-slot">
          <PoolCard pool={official} stake={stakes[official.address.toBase58()] || 0n} />
        </div>
      ) : (
        <article className="card official-slot">
          <div className="card-head">
            <div>
              <SyrupLogo size={48} />
              <h3>Syrup pool</h3>
              <div className="sub">Stake SYRUP · Earn SYRUP</div>
              <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
                <span className="badge official">Official</span>
                <span className="badge auto">Auto</span>
                <span className="badge done">Not live yet</span>
              </div>
            </div>
          </div>
          <div className="card-body">
            <p className="sub">The official $SYRUP pool is not live yet.</p>
          </div>
        </article>
      )}

      <div className="toolbar">
        <div>
          <h2 className="section-title" style={{ margin: 0 }}>Community Syrup pools</h2>
          <p className="sub" style={{ margin: "6px 0 0" }}>
            Creators fund rewards up front and can add more later. Deposited community tokens cannot be removed.
          </p>
        </div>
        <div className="filters">
          {(["live", "finished", "all"] as Filter[]).map((item) => (
            <button key={item} className={`pill ${filter === item ? "active" : ""}`} onClick={() => setFilter(item)}>
              {item[0].toUpperCase() + item.slice(1)}
            </button>
          ))}
          <label className="toggle">
            <input type="checkbox" checked={stakedOnly} onChange={(e) => setStakedOnly(e.target.checked)} />
            Staked only
          </label>
        </div>
      </div>

      {loading && <div className="empty">Loading pools from chain...</div>}
      {error && <div className="error">{error}</div>}
      {!loading && !error && community.length === 0 && (
        <div className="empty">
          <PillArt className="empty-art" alt="" />
          No community pools yet. Anyone can create one and fund rewards up front.
        </div>
      )}
      <div className="grid">
        {community.map((pool) => (
          <PoolCard key={pool.address.toBase58()} pool={pool} stake={stakes[pool.address.toBase58()] || 0n} />
        ))}
      </div>
    </>
  );
}

function PoolCard({ pool, stake }: { pool: PoolView; stake: bigint }) {
  const now = Math.floor(Date.now() / 1000);
  const live = pool.endTime > now;
  const apr = estimateApr({
    rewardPerSecond: Number(pool.rewardPerSecond),
    rewardDecimals: pool.rewardDecimals,
    totalStaked: Number(pool.totalStaked),
    stakeDecimals: pool.stakeDecimals,
  });
  return (
    <article className="card">
      <div className="card-head">
        <div>
          <div className="token-stack">
            <TokenLogo mint={pool.stakeMint.toBase58()} symbol={pool.stakeSymbol} />
            <TokenLogo mint={pool.rewardMint.toBase58()} symbol={pool.rewardSymbol} reward />
          </div>
          <h3>{pool.isOfficial ? "Syrup pool" : pool.name || "Community pool"}</h3>
          <div className="sub">
            Stake {pool.stakeSymbol} · Earn {pool.rewardSymbol}
          </div>
          <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
            {pool.isOfficial && <span className="badge official">Official</span>}
            <span className={`badge ${pool.autoCompound ? "auto" : "manual"}`}>
              {pool.autoCompound ? "Auto" : "Manual"}
            </span>
            <span className={`badge ${live ? "live" : "done"}`}>{live ? "Live" : "Finished"}</span>
          </div>
        </div>
        <div className="apr-block">
          <div className="label">APR</div>
          <div className="apr">{apr == null ? "—" : `${apr.toFixed(2)}%`}</div>
          <div className="sub">{formatTimeLeft(pool.endTime)}</div>
        </div>
      </div>
      <div className="card-body">
        <div className="stat-row">
          <span className="sub">Total staked</span>
          <strong>{formatAmount(pool.totalStaked, pool.stakeDecimals)}</strong>
        </div>
        <div className="stat-row">
          <span className="sub">Your stake</span>
          <strong>{formatAmount(stake, pool.stakeDecimals)}</strong>
        </div>
        <div className="actions">
          <Link className="btn" to={`/pool/${pool.poolId}`}>
            {stake > 0n ? "Manage" : "Stake"}
          </Link>
        </div>
      </div>
    </article>
  );
}

export function pendingFor(pool: PoolView, amount: bigint, debt: bigint) {
  return pendingRewards(amount, pool.accRewardPerShare, debt);
}
