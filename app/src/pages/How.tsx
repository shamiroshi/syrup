import { APR_FORMULA } from "../lib/apr";
import { PillArt } from "../components/SyrupLogo";

export function HowPage() {
  return (
    <>
      <section className="hero hero-split">
        <div className="hero-copy">
          <h1>How Syrup works</h1>
          <p>
            A Syrup pool is a place to stake one token and earn rewards over time. You do not need a liquidity pair or LP
            tokens. Classic SPL tokens and Token-2022 tokens both work, including mixed pairs.
          </p>
        </div>
        <PillArt className="hero-art" alt="" />
      </section>
      <div className="how-steps">
        <article className="card">
          <div className="card-body">
            <h3>1. Stake one token</h3>
            <p className="sub">
              Deposit a single token into a pool. You can earn that same token, or a different token. There is no need to
              pair it with another coin first. Your share of the pool is simply how much you staked compared with everyone
              else in that pool.
            </p>
          </div>
        </article>
        <article className="card">
          <div className="card-body">
            <h3>2. Earn over time</h3>
            <p className="sub">
              The pool creator deposits the full reward amount up front and chooses how long those rewards should last.
              Rewards then stream out over that duration. Anyone can later contribute more of that same reward token.
              Contributed tokens cannot be taken back, and they do not extend the pool. If you hold a larger share of the
              staked tokens, you earn a larger share of the rewards. An empty pool does not invent extra yield. Rewards
              only come from tokens that were actually funded.
            </p>
          </div>
        </article>
        <article className="card">
          <div className="card-body">
            <h3>3. Auto-compound</h3>
            <p className="sub">
              When the stake token and the reward token are the same, the pool can restake your rewards automatically.
              Those rewards join your staked balance, so your stack can grow without you claiming by hand. If the two
              tokens are different, you harvest rewards instead of compounding them.
            </p>
          </div>
        </article>
        <article className="card">
          <div className="card-body">
            <h3>4. Withdraw anytime</h3>
            <p className="sub">
              There is no forced lock. You can unstake your own tokens whenever you want. Pending rewards settle in the
              same action, so you do not have to claim first and then withdraw. You can only move your own stake, never
              someone else's.
            </p>
          </div>
        </article>
        <article className="card">
          <div className="card-body">
            <h3>5. Create a community pool</h3>
            <p className="sub">
              Anyone can create a community pool. Search for the tokens by name or paste a contract address. Creators can
              reward stakers with any token they want. Stake one token, then pay rewards in that same token or a different
              one. Creating a pool burns $100 worth of SYRUP. The creator must deposit the reward tokens up front. After
              those rewards are deposited, they cannot be taken back out. The creator can only add more rewards later.
            </p>
          </div>
        </article>
      </div>
      <div className="notice how-note">
        APR is an estimate. It changes as more tokens are staked and as token prices move. It is not a promised return.
        <div className="sub" style={{ marginTop: 8 }}>{APR_FORMULA}</div>
      </div>
      <div className="notice how-note">
        The official $SYRUP pool sits at the top of the homepage. Community pools are listed below it.
      </div>
    </>
  );
}
