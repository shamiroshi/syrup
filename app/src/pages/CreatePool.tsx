import { useCallback, useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  configSyrupMint,
  configSyrupPriceE8,
  createCommunityPool,
  detectMint,
  fetchConfig,
  getConnection,
  getTokenConnection,
} from "../lib/chain";
import { formatAmount, toRaw } from "../lib/format";
import { friendlyError } from "../lib/errors";
import { formatUsdPrice, syrupRawForCreatePool } from "../lib/pricing";
import { lookupSolanaToken, type TokenSearchHit } from "../lib/tokenSearch";
import { PillArt } from "../components/SyrupLogo";
import { TokenSearchField, type ResolvedToken } from "../components/TokenSearchField";

const REWARD_COPY =
  "Creators can reward stakers with any token they want. Stake one token, then pay rewards in that same token or a different one.";

async function resolveChosenToken(mint: string, hint?: TokenSearchHit | null): Promise<ResolvedToken> {
  const address = mint.trim();
  let search = hint && hint.mint === address ? hint : null;
  try {
    search = search || (await lookupSolanaToken(address));
  } catch {
    // Search is optional. A pasted address can still be read from chain.
  }
  try {
    const info = await detectMint(getTokenConnection(), new PublicKey(address));
    const fallbackSymbol = address.slice(0, 4);
    return {
      mint: address,
      name: info.name && info.name !== fallbackSymbol ? info.name : search?.name || info.name || info.symbol,
      symbol: info.symbol && info.symbol !== fallbackSymbol ? info.symbol : search?.symbol || info.symbol,
      decimals: info.decimals,
      kind: info.kind,
      source: "chain",
    };
  } catch (err) {
    if (search) {
      return {
        mint: address,
        name: search.name,
        symbol: search.symbol,
        decimals: search.decimals,
        kind: search.kind,
        source: "search",
      };
    }
    throw err;
  }
}

export function CreatePoolPage() {
  const wallet = useWallet();
  const [stakeMint, setStakeMint] = useState("");
  const [rewardMint, setRewardMint] = useState("");
  const [stakeHint, setStakeHint] = useState<TokenSearchHit | null>(null);
  const [rewardHint, setRewardHint] = useState<TokenSearchHit | null>(null);
  const [stakeToken, setStakeToken] = useState<ResolvedToken | null>(null);
  const [rewardToken, setRewardToken] = useState<ResolvedToken | null>(null);
  const [stakeResolving, setStakeResolving] = useState(false);
  const [rewardResolving, setRewardResolving] = useState(false);
  const [rewardAmount, setRewardAmount] = useState("");
  const [days, setDays] = useState("30");
  const [name, setName] = useState("");
  const [autoCompound, setAutoCompound] = useState(true);
  const [preview, setPreview] = useState<{ stakeSymbol: string; rewardSymbol: string; decimals: number; rewardDecimals: number; stakeKind: string; rewardKind: string } | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [syrupReady, setSyrupReady] = useState(false);
  const [priceReady, setPriceReady] = useState(false);
  const [burnAmount, setBurnAmount] = useState<bigint | null>(null);
  const [syrupDecimals, setSyrupDecimals] = useState(6);
  const [platformPrice, setPlatformPrice] = useState("");

  const sameMint = stakeMint.trim() !== "" && stakeMint.trim() === rewardMint.trim();
  const canCreate = syrupReady && priceReady && burnAmount != null;

  const onStakeMint = useCallback((mint: string, hit?: TokenSearchHit) => {
    setStakeMint(mint);
    setStakeHint(hit && hit.mint === mint ? hit : null);
    if (!mint) {
      setStakeToken(null);
      setPreview(null);
    }
  }, []);

  const onRewardMint = useCallback((mint: string, hit?: TokenSearchHit) => {
    setRewardMint(mint);
    setRewardHint(hit && hit.mint === mint ? hit : null);
    if (!mint) {
      setRewardToken(null);
      setPreview(null);
    }
  }, []);

  useEffect(() => {
    const connection = getConnection();
    let cancelled = false;
    async function loadBurn() {
      try {
        const config = await fetchConfig(connection);
        const mint = configSyrupMint(config);
        const priceE8 = configSyrupPriceE8(config);
        if (!mint) {
          if (!cancelled) {
            setSyrupReady(false);
            setPriceReady(false);
            setBurnAmount(null);
          }
          return;
        }
        const syrup = await detectMint(connection, mint);
        if (cancelled) return;
        setSyrupReady(true);
        setSyrupDecimals(syrup.decimals);
        if (priceE8 <= 0n) {
          setPriceReady(false);
          setBurnAmount(null);
          setPlatformPrice("");
          return;
        }
        setPriceReady(true);
        setPlatformPrice(formatUsdPrice(priceE8));
        setBurnAmount(syrupRawForCreatePool(priceE8, syrup.decimals));
      } catch {
        if (!cancelled) {
          setSyrupReady(false);
          setPriceReady(false);
          setBurnAmount(null);
        }
      }
    }
    loadBurn();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!stakeMint) {
      setStakeToken(null);
      setStakeResolving(false);
      return;
    }
    let cancelled = false;
    setStakeResolving(true);
    resolveChosenToken(stakeMint, stakeHint)
      .then((token) => {
        if (!cancelled) setStakeToken(token);
      })
      .catch(() => {
        if (!cancelled) setStakeToken(null);
      })
      .finally(() => {
        if (!cancelled) setStakeResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stakeMint, stakeHint]);

  useEffect(() => {
    if (!rewardMint) {
      setRewardToken(null);
      setRewardResolving(false);
      return;
    }
    let cancelled = false;
    setRewardResolving(true);
    resolveChosenToken(rewardMint, rewardHint)
      .then((token) => {
        if (!cancelled) setRewardToken(token);
      })
      .catch(() => {
        if (!cancelled) setRewardToken(null);
      })
      .finally(() => {
        if (!cancelled) setRewardResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rewardMint, rewardHint]);

  useEffect(() => {
    if (stakeToken?.source === "chain" && rewardToken?.source === "chain") {
      setPreview({
        stakeSymbol: stakeToken.symbol,
        rewardSymbol: rewardToken.symbol,
        decimals: stakeToken.decimals ?? 0,
        rewardDecimals: rewardToken.decimals ?? 0,
        stakeKind: stakeToken.kind === "token-2022" ? "Token-2022" : "SPL Token",
        rewardKind: rewardToken.kind === "token-2022" ? "Token-2022" : "SPL Token",
      });
      if (stakeToken.mint !== rewardToken.mint) setAutoCompound(false);
      setError("");
    } else {
      setPreview(null);
    }
  }, [stakeToken, rewardToken, stakeMint, rewardMint]);

  async function loadPreview() {
    setError("");
    try {
      const [stake, reward] = await Promise.all([
        resolveChosenToken(stakeMint.trim(), stakeHint),
        resolveChosenToken(rewardMint.trim(), rewardHint),
      ]);
      setStakeToken(stake);
      setRewardToken(reward);
      if (stake.decimals == null || reward.decimals == null) {
        setPreview(null);
        setError("Could not read that token. Check the contract address and try again.");
        return;
      }
      setPreview({
        stakeSymbol: stake.symbol,
        rewardSymbol: reward.symbol,
        decimals: stake.decimals ?? 0,
        rewardDecimals: reward.decimals ?? 0,
        stakeKind: stake.kind === "token-2022" ? "Token-2022" : "SPL Token",
        rewardKind: reward.kind === "token-2022" ? "Token-2022" : "SPL Token",
      });
      if (stake.mint !== reward.mint) setAutoCompound(false);
    } catch (err) {
      setPreview(null);
      setError(friendlyError(err, "Could not read that token."));
    }
  }

  const daily = useMemo(() => {
    if (!preview || !rewardAmount || !days) return 0;
    return Number(rewardAmount) / Number(days);
  }, [preview, rewardAmount, days]);

  async function submit() {
    if (!wallet.publicKey) return;
    setBusy(true);
    setError("");
    try {
      if (!preview) await loadPreview();
      const connection = getConnection();
      const reward = await detectMint(connection, new PublicKey(rewardMint.trim()));
      await createCommunityPool({
        connection,
        wallet,
        stakeMint: new PublicKey(stakeMint.trim()),
        rewardMint: new PublicKey(rewardMint.trim()),
        rewardAmount: toRaw(rewardAmount, reward.decimals),
        durationSeconds: Math.max(1, Number(days)) * 86400,
        autoCompound: sameMint && autoCompound,
        name: name.slice(0, 32) || "Community pool",
      });
      setStatus("Pool created. $100 worth of SYRUP was burned, and rewards are funded.");
    } catch (err) {
      setError(friendlyError(err, "Could not create the pool."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="hero hero-split">
        <div className="hero-copy">
          <h1>Create a Syrup pool</h1>
          <p>
            Anyone can launch a single-sided pool with classic SPL tokens or Token-2022 tokens, including mixed pairs.
            Search by token name or paste a contract address. {REWARD_COPY} Creating a pool burns $100 worth of SYRUP.
            Fund the full reward amount up front. After you deposit, those reward tokens stay in the pool. You can add
            more later. You cannot take them back.
          </p>
        </div>
        <PillArt className="hero-art" alt="" />
      </section>
      <article className="card create-card">
        <div className="card-body form">
          <div className="warn">Creating a pool burns $100 worth of SYRUP in the same transaction. If the burn cannot complete, the pool is not created.</div>
          <div className="notice">
            {!syrupReady
              ? "Community pool creation is paused until $SYRUP is listed."
              : !priceReady || burnAmount == null
                ? "Pool creation is paused until a SYRUP price is available."
                : `You will burn ${formatAmount(burnAmount, syrupDecimals, 6)} SYRUP, worth $100 at the current platform SYRUP price of $${platformPrice}.`}
          </div>
          <div className="warn">Deposited tokens cannot be removed. Community creators can only add rewards, never withdraw them.</div>
          <div className="notice">{REWARD_COPY}</div>
          <label>Pool name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={32} /></label>
          <TokenSearchField
            label="Stake token"
            mint={stakeMint}
            resolved={stakeToken}
            resolving={stakeResolving}
            helper="Search by name, symbol, or contract address. You can paste a new token address even if it is not in the list."
            onMintChange={onStakeMint}
          />
          <TokenSearchField
            label="Reward token"
            mint={rewardMint}
            resolved={rewardToken}
            resolving={rewardResolving}
            helper={REWARD_COPY}
            onMintChange={onRewardMint}
          />
          <button className="btn ghost" type="button" onClick={loadPreview}>Check tokens</button>
          {preview && <div className="notice">Stake {preview.stakeSymbol} ({preview.stakeKind}, {preview.decimals} decimals) · Earn {preview.rewardSymbol} ({preview.rewardKind})</div>}
          <label>Reward amount<input value={rewardAmount} onChange={(e) => setRewardAmount(e.target.value)} /></label>
          <label>Duration (days)<input value={days} onChange={(e) => setDays(e.target.value)} /></label>
          <label className="toggle">
            <input type="checkbox" checked={autoCompound && sameMint} disabled={!sameMint} onChange={(e) => setAutoCompound(e.target.checked)} />
            Auto-compound (only if stake token equals reward token)
          </label>
          <div className="notice">
            Reward per day: {daily ? daily.toLocaleString() : "—"}
            <div className="sub">APR is calculated on the pool after people stake. It changes as the amount staked changes.</div>
          </div>
          <button className="btn" disabled={!wallet.connected || busy || !canCreate || !stakeMint || !rewardMint || !rewardAmount} onClick={submit}>
            Create and fund pool
          </button>
          {!wallet.connected && <div className="notice">Connect a wallet to create a pool.</div>}
          {status && <div className="notice">{status}</div>}
          {error && <div className="error">{error}</div>}
        </div>
      </article>
    </>
  );
}
