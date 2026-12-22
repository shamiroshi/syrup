import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ENV_LOCAL_PATH = path.join(APP_DIR, ".env.local");
const ENV_PATH = path.join(APP_DIR, ".env");

const KEY_LINE = /^\s*HELIUS_API_KEY\s*=\s*(.*)\s*$/;
const RPC_LINE = /^\s*HELIUS_RPC_URL\s*=\s*(.*)\s*$/;
const CLUSTER_LINE = /^\s*VITE_SOLANA_CLUSTER\s*=\s*(.*)\s*$/;

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function readLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, "utf8").split(/\r?\n/);
}

export function readLocalCluster() {
  for (const filePath of [ENV_LOCAL_PATH, ENV_PATH]) {
    for (const line of readLines(filePath)) {
      const match = CLUSTER_LINE.exec(line);
      if (match) return unquote(match[1]).toLowerCase();
    }
  }
  return "devnet";
}

export function heliusHttpHost(cluster = readLocalCluster()) {
  if (cluster === "mainnet" || cluster === "mainnet-beta") {
    return "https://mainnet.helius-rpc.com/";
  }
  return "https://devnet.helius-rpc.com/";
}

export function buildHeliusRpcUrl(apiKey, cluster = readLocalCluster()) {
  const url = new URL(heliusHttpHost(cluster));
  url.searchParams.set("api-key", apiKey);
  return url.toString();
}

export function readHeliusApiKey() {
  for (const line of readLines(ENV_LOCAL_PATH)) {
    const match = KEY_LINE.exec(line);
    if (!match) continue;
    const key = unquote(match[1]);
    return key || null;
  }
  return null;
}

export function localHeliusRpcUrl() {
  const key = readHeliusApiKey();
  if (!key) return null;
  return buildHeliusRpcUrl(key);
}

export function hasSavedHeliusKey() {
  return Boolean(readHeliusApiKey());
}

function upsertEnvLine(lines, matcher, nextLine) {
  let found = false;
  const next = lines.map((line) => {
    if (!matcher.test(line)) return line;
    found = true;
    return nextLine;
  });
  if (!found) next.push(nextLine);
  return next;
}

export function saveHeliusApiKey(apiKey) {
  const key = String(apiKey ?? "").trim();
  if (!key) {
    throw new Error("Paste a Helius API key before saving.");
  }
  if (/\s/.test(key) || key.length < 8 || key.length > 256) {
    throw new Error("That does not look like a Helius API key.");
  }

  const rpcUrl = buildHeliusRpcUrl(key);
  const existing = fs.existsSync(ENV_LOCAL_PATH)
    ? fs.readFileSync(ENV_LOCAL_PATH, "utf8").split(/\r?\n/)
    : [];
  let lines = existing.filter((line, index, all) => !(index === all.length - 1 && line === ""));
  lines = upsertEnvLine(lines, KEY_LINE, `HELIUS_API_KEY=${key}`);
  lines = upsertEnvLine(lines, RPC_LINE, `HELIUS_RPC_URL=${rpcUrl}`);
  fs.writeFileSync(ENV_LOCAL_PATH, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  return { rpcHost: heliusHttpHost() };
}
