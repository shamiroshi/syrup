import { useEffect, useState } from "react";
import { fetchTokenLogoUrls } from "../lib/tokenLogo";

type Props = {
  mint: string;
  symbol: string;
  reward?: boolean;
};

export function TokenLogo({ mint, symbol, reward = false }: Props) {
  const [urls, setUrls] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const className = `token-icon${reward ? " reward" : ""}`;
  const label = (symbol || "?").slice(0, 2);

  useEffect(() => {
    let cancelled = false;
    setUrls([]);
    setIndex(0);
    fetchTokenLogoUrls(mint)
      .then((next) => {
        if (!cancelled) setUrls(next);
      })
      .catch(() => {
        if (!cancelled) setUrls([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mint]);

  const src = urls[index];
  if (!src) {
    return (
      <div className={className} title={symbol}>
        {label}
      </div>
    );
  }

  return (
    <img
      className={className}
      src={src}
      alt=""
      title={symbol}
      referrerPolicy="no-referrer"
      onError={() => setIndex((current) => current + 1)}
    />
  );
}
