import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { shortKey } from "../lib/format";
import { isMintAddress, searchSolanaTokens, type TokenSearchHit } from "../lib/tokenSearch";

export type ResolvedToken = {
  mint: string;
  name: string;
  symbol: string;
  decimals?: number;
  kind?: "spl" | "token-2022";
  source: "chain" | "search" | "paste";
};

type Props = {
  label: string;
  mint: string;
  resolved: ResolvedToken | null;
  resolving: boolean;
  helper?: string;
  onMintChange: (mint: string, hit?: TokenSearchHit) => void;
};

export function TokenSearchField({ label, mint, resolved, resolving, helper, onMintChange }: Props) {
  const inputId = useId();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const onMintChangeRef = useRef(onMintChange);
  onMintChangeRef.current = onMintChange;
  const [query, setQuery] = useState(mint);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hits, setHits] = useState<TokenSearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [searchError, setSearchError] = useState("");

  useEffect(() => {
    if (!open) setQuery(mint);
  }, [mint, open]);

  useEffect(() => {
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setHits([]);
      setBusy(false);
      setSearchError("");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setBusy(true);
      setSearchError("");
      try {
        const results = await searchSolanaTokens(q, controller.signal);
        if (controller.signal.aborted) return;
        setHits(results);
        setActive(0);
        if (isMintAddress(q)) {
          onMintChangeRef.current(q, results.find((item) => item.mint === q) || results[0]);
          setOpen(false);
        }
      } catch {
        if (controller.signal.aborted) return;
        setHits(isMintAddress(q) ? [{ mint: q, name: "Contract address", symbol: q.slice(0, 4) }] : []);
        setSearchError(isMintAddress(q) ? "" : "Token search is busy. You can still paste a contract address.");
        if (isMintAddress(q)) {
          onMintChangeRef.current(q);
          setOpen(false);
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 280);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, open]);

  function choose(hit: TokenSearchHit) {
    onMintChange(hit.mint, hit);
    setQuery(hit.mint);
    setOpen(false);
    setHits([]);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActive((value) => Math.min(value + 1, Math.max(hits.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((value) => Math.max(value - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (hits[active]) choose(hits[active]);
      else if (isMintAddress(query)) {
        onMintChange(query.trim());
        setOpen(false);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  const showList = open && query.trim().length >= 2;

  return (
    <div className="token-search" ref={rootRef}>
      <label htmlFor={inputId}>{label}</label>
      {helper && <div className="sub token-search-help">{helper}</div>}
      <div className={`token-search-box${open ? " open" : ""}`}>
        <input
          id={inputId}
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="Search by name or contract address"
          onFocus={() => {
            setOpen(true);
            setQuery(mint || query);
          }}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            setOpen(true);
            if (next.trim() !== mint) onMintChange("");
          }}
          onKeyDown={onKeyDown}
        />
        {mint && (
          <button
            className="token-search-clear"
            type="button"
            onClick={() => {
              onMintChange("");
              setQuery("");
              setHits([]);
              setOpen(true);
            }}
          >
            Clear
          </button>
        )}
        {showList && (
          <div className="token-search-list" id={listId} role="listbox">
            {busy && <div className="token-search-empty">Searching Solana tokens...</div>}
            {!busy && searchError && <div className="token-search-empty">{searchError}</div>}
            {!busy && !searchError && hits.length === 0 && (
              <div className="token-search-empty">
                {isMintAddress(query)
                  ? "No list match yet. This contract address will still be used."
                  : "No matching tokens. Try another name, or paste a contract address."}
              </div>
            )}
            {!busy &&
              hits.map((hit, index) => (
                <button
                  key={hit.mint}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={`token-search-hit${index === active ? " active" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(hit)}
                >
                  {hit.icon ? (
                    <img className="token-search-icon" src={hit.icon} alt="" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="token-search-icon fallback">{hit.symbol.slice(0, 1)}</span>
                  )}
                  <span className="token-search-meta">
                    <strong>
                      {hit.name} <em>{hit.symbol}</em>
                    </strong>
                    <span className="sub">
                      {shortKey(hit.mint, 4)}
                      {hit.kind ? ` · ${hit.kind === "token-2022" ? "Token-2022" : "SPL Token"}` : ""}
                    </span>
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>
      {mint && (
        <div className="token-picked">
          {resolving
            ? "Reading token details..."
            : resolved
              ? `${resolved.name} (${resolved.symbol}) · ${shortKey(resolved.mint, 4)}${
                  resolved.source === "chain" && resolved.decimals != null ? ` · ${resolved.decimals} decimals` : ""
                }${resolved.kind ? ` · ${resolved.kind === "token-2022" ? "Token-2022" : "SPL Token"}` : ""}${
                  resolved.source === "chain" ? "" : " · name from token search"
                }`
              : `Using ${shortKey(mint, 4)}`}
        </div>
      )}
    </div>
  );
}
