import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  configSyrupMint,
  configSyrupPriceE8,
  createOfficialPool,
  fetchConfig,
  getConnection,
  setSyrupPrice,
} from "../lib/chain";
import { friendlyError } from "../lib/errors";
import { formatUsdPrice } from "../lib/pricing";
import { PillArt, SyrupLogo } from "../components/SyrupLogo";

export function SyrupPage() {
  const wallet = useWallet();
  const [admin, setAdmin] = useState("");
  const [mintListed, setMintListed] = useState(false);
  const [priceLabel, setPriceLabel] = useState("");
  const [priceInput, setPriceInput] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  async function reload() {
    const config = await fetchConfig(getConnection());
    setAdmin(config?.admin?.toBase58?.() || "");
    setMintListed(Boolean(configSyrupMint(config)));
    const price = configSyrupPriceE8(config);
    setPriceLabel(price > 0n ? formatUsdPrice(price) : "");
  }

  useEffect(() => {
    reload().catch(() => {
      setAdmin("");
      setMintListed(false);
      setPriceLabel("");
    });
  }, []);

  const isAdmin = Boolean(wallet.publicKey && admin && wallet.publicKey.toBase58() === admin);

  return (
    <>
      <section className="hero hero-split">
        <div className="hero-copy">
          <SyrupLogo size={72} />
          <h1>$SYRUP</h1>
          <p>Stake $SYRUP in the official Syrup pool. Creating a community pool burns $100 worth of SYRUP.</p>
        </div>
        <PillArt className="hero-art" alt="" />
      </section>
      {!mintListed ? (
        <div className="warn">$SYRUP is not listed yet. The official pool will appear here when it is live.</div>
      ) : (
        <div className="notice">
          {priceLabel
            ? `Platform SYRUP price used for pool-creation burns: $${priceLabel}`
            : "A SYRUP price for pool creation is not available yet."}
        </div>
      )}
      <article className="card">
        <div className="card-body form">
          <p>Stake $SYRUP in the official Syrup pool to earn $SYRUP with auto-compounding. Withdraw at any moment.</p>
          {mintListed && isAdmin && (
            <>
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await createOfficialPool({
                      connection: getConnection(),
                      wallet,
                      rewardAmount: 0n,
                      durationSeconds: 30 * 86400,
                    });
                    setStatus("Official pool created. Add SYRUP rewards from the pool page.");
                  } catch (err) {
                    setError(friendlyError(err, "Could not create the official pool."));
                  }
                }}
              >
                Create official pool
              </button>
              <label>
                Platform SYRUP price (USD)
                <input value={priceInput} onChange={(e) => setPriceInput(e.target.value)} placeholder="0.00" />
              </label>
              <button
                className="btn secondary"
                onClick={async () => {
                  try {
                    const usd = Number(priceInput);
                    if (!Number.isFinite(usd) || usd <= 0) throw new Error("Enter a SYRUP price greater than zero.");
                    const priceE8 = BigInt(Math.round(usd * 100_000_000));
                    await setSyrupPrice(getConnection(), wallet, priceE8);
                    await reload();
                    setStatus("Platform SYRUP price updated.");
                  } catch (err) {
                    setError(friendlyError(err, "Could not update the SYRUP price."));
                  }
                }}
              >
                Update SYRUP price
              </button>
            </>
          )}
          {status && <div className="notice">{status}</div>}
          {error && <div className="error">{error}</div>}
        </div>
      </article>
    </>
  );
}
