import { useEffect, useState } from "react";
import { formatUsdAmount } from "../lib/pricing";
import { loadTvlSnapshot, type TvlSnapshot } from "../lib/tvl";

export function TvlCounter() {
  const [snapshot, setSnapshot] = useState<TvlSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const next = await loadTvlSnapshot();
        if (cancelled) return;
        setSnapshot(next);
        setError("");
      } catch {
        if (!cancelled) setError("TVL could not be loaded right now.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    const id = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const value = snapshot?.displayValue || (loading ? "…" : "—");

  return (
    <section className="tvl-banner" aria-live="polite">
      <div className="tvl-copy">
        <div className="tvl-kicker">TVL under management</div>
        <div className="tvl-value">{value}</div>
        <p className="tvl-label">
          Total platform assets in USD: tokens currently held in Syrup stake vaults and reward vaults.
        </p>
        {snapshot && !snapshot.nothingHeld && (
          <p className="sub">
            Includes staked principal and reward inventory.
            {snapshot.priceSources?.length ? ` Priced from ${snapshot.priceSources.join(" + ")} market data.` : ""}
          </p>
        )}
        {snapshot?.nothingHeld && <p className="sub">Syrup vaults currently hold no tokens.</p>}
        {snapshot?.hasUnpriced && (
          <p className="tvl-unpriced">
            Unpriced vault assets are not included in the USD total:{" "}
            {snapshot.unpriced
              .map((item) => `${item.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${item.symbol}`)
              .join(", ")}
            .
          </p>
        )}
        {snapshot && snapshot.hasUnpriced && snapshot.pricedUsd > 0 && (
          <p className="sub">Priced TVL shown above is {formatUsdAmount(snapshot.pricedUsd)}.</p>
        )}
        {error && <p className="tvl-unpriced">{error}</p>}
      </div>
    </section>
  );
}
