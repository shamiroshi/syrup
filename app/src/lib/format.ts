export function shortKey(value: string, size = 4): string {
  if (value.length <= size * 2 + 3) return value;
  return `${value.slice(0, size)}...${value.slice(-size)}`;
}

export function fromRaw(amount: bigint | number | string, decimals: number): number {
  const raw = typeof amount === "bigint" ? amount : BigInt(amount.toString());
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = raw % base;
  return Number(whole) + Number(frac) / Number(base);
}

export function toRaw(amount: string, decimals: number): bigint {
  const [whole, frac = ""] = amount.trim().split(".");
  const fracPadded = (frac + "0".repeat(decimals)).slice(0, decimals);
  const cleanedWhole = whole.replace(/[^\d]/g, "") || "0";
  return BigInt(cleanedWhole) * 10n ** BigInt(decimals) + BigInt(fracPadded || "0");
}

export function formatAmount(amount: bigint | number, decimals: number, digits = 4): string {
  const value = typeof amount === "number" ? amount : fromRaw(amount, decimals);
  if (!Number.isFinite(value)) return "0";
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function formatTimeLeft(endTime: number, now = Math.floor(Date.now() / 1000)): string {
  const delta = endTime - now;
  if (delta <= 0) return "Finished";
  const days = Math.floor(delta / 86400);
  const hours = Math.floor((delta % 86400) / 3600);
  const mins = Math.floor((delta % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function decodeName(bytes: number[] | Uint8Array): string {
  const arr = Array.from(bytes);
  const end = arr.indexOf(0);
  return new TextDecoder().decode(Uint8Array.from(end >= 0 ? arr.slice(0, end) : arr)).trim();
}
