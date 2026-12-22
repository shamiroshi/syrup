export function friendlyError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  const raw = err instanceof Error ? err.message : String(err || "");
  const text = raw.toLowerCase();
  if (!raw) return fallback;
  if (text.includes("user rejected") || text.includes("rejected the request")) return "The wallet request was cancelled.";
  if (text.includes("insufficient") && text.includes("syrup")) return "You need enough SYRUP to burn $100 worth for pool creation.";
  if (text.includes("syrup price is missing") || text.includes("syruppricemissing")) {
    return "Pool creation is paused until a SYRUP price is available.";
  }
  if (text.includes("syrup mint is not configured") || text.includes("syrupmintnotconfigured")) {
    return "Community pool creation is paused until $SYRUP is listed.";
  }
  if (text.includes("not enough syrup")) return "You need enough SYRUP to burn $100 worth for pool creation.";
  if (text.includes("community pool rewards cannot be withdrawn")) return "Deposited community rewards cannot be removed.";
  if (text.includes("this pool has ended") || text.includes("poolendedneedextend")) {
    return "This pool has ended. Only the creator or admin can extend it before more rewards can be added.";
  }
  if (text.includes("no surplus") || text.includes("nosurplus") || text.includes("exceeds surplus")) {
    return "Only unallocated surplus can be removed. Funded and contributed rewards stay in the pool.";
  }
  if (text.includes("unauthorized")) return "This wallet cannot perform that action.";
  if (text.includes("connect a wallet")) return "Connect a wallet to continue.";
  if (text.includes("mint account not found") || text.includes("could not find") || text.includes("that token could not be found")) return "That token could not be found.";
  if (text.includes("that token type is not supported")) return "That token type is not supported. Use a classic SPL token or a Token-2022 token.";
  if (text.includes("token-2022 coin uses a feature")) return "This Token-2022 coin uses a feature Syrup cannot stake.";
  if (text.includes("failed to fetch") || text.includes("network") || text.includes("429")) {
    return "The network is busy. Please try again in a moment.";
  }
  if (raw.length > 180) return fallback;
  return raw;
}
