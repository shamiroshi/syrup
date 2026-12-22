import { clusterApiUrl, PublicKey } from "@solana/web3.js";

export const PROGRAM_ID = new PublicKey(
  import.meta.env.VITE_PROGRAM_ID || "14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE"
);

export const CLUSTER = (import.meta.env.VITE_SOLANA_CLUSTER || "mainnet-beta").toLowerCase();

export function rpcUrl(): string {
  if (import.meta.env.VITE_RPC_URL) return import.meta.env.VITE_RPC_URL;
  if (CLUSTER === "mainnet" || CLUSTER === "mainnet-beta") return "https://solana-rpc.publicnode.com";
  if (CLUSTER === "testnet") return clusterApiUrl("testnet");
  if (CLUSTER === "localnet" || CLUSTER === "localhost") return "http://127.0.0.1:8899";
  return clusterApiUrl("devnet");
}

export function tokenRpcUrl(): string {
  if (import.meta.env.VITE_TOKEN_RPC_URL) return import.meta.env.VITE_TOKEN_RPC_URL;
  if (CLUSTER === "mainnet" || CLUSTER === "mainnet-beta") return rpcUrl();
  return clusterApiUrl("mainnet-beta");
}

export const SYRUP_CA = "R5cJa46bYHMYrX1uCapJoHths1Y5Pd1uDtxbYZSyrUp";

export function configuredSyrupMint(): PublicKey | null {
  const raw = (import.meta.env.VITE_SYRUP_MINT || SYRUP_CA).trim();
  if (!raw) return null;
  try {
    return new PublicKey(raw);
  } catch {
    return null;
  }
}

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
