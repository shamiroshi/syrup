import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
  getMint,
} from "@solana/spl-token";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import idl from "../idl/syrup_pools.json";
import { PROGRAM_ID, SYRUP_CA, configuredSyrupMint, rpcUrl, tokenRpcUrl } from "../config";
import { decodeName } from "./format";
import { syrupRawForCreatePool } from "./pricing";

export type WalletLike = {
  publicKey: PublicKey | null;
  signTransaction?: AnchorProvider["wallet"]["signTransaction"];
  signAllTransactions?: AnchorProvider["wallet"]["signAllTransactions"];
};

type AccountClient = {
  globalConfig: { fetch: (address: PublicKey) => Promise<Record<string, unknown>> };
  pool: {
    fetch: (address: PublicKey) => Promise<Record<string, unknown>>;
    all: () => Promise<Array<{ publicKey: PublicKey; account: Record<string, unknown> }>>;
  };
  userPosition: { fetch: (address: PublicKey) => Promise<{ amount: BN; rewardDebt: BN }> };
};

export type MintInfo = {
  address: PublicKey;
  decimals: number;
  tokenProgram: PublicKey;
  symbol: string;
  name: string;
  kind: "spl" | "token-2022";
};

const METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const SUPPORTED_TOKEN_2022_EXTENSIONS = new Set<number>([
  ExtensionType.MetadataPointer,
  ExtensionType.TokenMetadata,
  ExtensionType.GroupPointer,
  ExtensionType.GroupMemberPointer,
  ExtensionType.TokenGroup,
  ExtensionType.TokenGroupMember,
]);

function tokenKind(program: PublicKey): "spl" | "token-2022" {
  return program.equals(TOKEN_2022_PROGRAM_ID) ? "token-2022" : "spl";
}

function cleanSymbol(value: string): string {
  return value.replace(/\0/g, "").trim();
}

function metadataPda(mint: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("metadata"), METADATA_PROGRAM_ID.toBytes(), mint.toBytes()],
    METADATA_PROGRAM_ID
  )[0];
}

function readMetaplexName(data: Uint8Array): string | null {
  if (data.length < 80) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nameLen = view.getUint32(65, true);
  if (nameLen <= 0 || data.length < 69 + nameLen) return null;
  const name = cleanSymbol(new TextDecoder().decode(data.slice(69, 69 + nameLen)));
  return name || null;
}

function readMetaplexSymbol(data: Uint8Array): string | null {
  if (data.length < 80) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nameLen = view.getUint32(65, true);
  const symbolLenOffset = 69 + nameLen;
  if (data.length < symbolLenOffset + 4) return null;
  const symbolLen = view.getUint32(symbolLenOffset, true);
  const start = symbolLenOffset + 4;
  if (symbolLen <= 0 || data.length < start + symbolLen) return null;
  const symbol = cleanSymbol(new TextDecoder().decode(data.slice(start, start + symbolLen)));
  return symbol || null;
}

function readMetaplexUri(data: Uint8Array): string | null {
  if (data.length < 80) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nameLen = view.getUint32(65, true);
  const symbolLenOffset = 69 + nameLen;
  if (data.length < symbolLenOffset + 4) return null;
  const symbolLen = view.getUint32(symbolLenOffset, true);
  const uriLenOffset = symbolLenOffset + 4 + symbolLen;
  if (data.length < uriLenOffset + 4) return null;
  const uriLen = view.getUint32(uriLenOffset, true);
  const start = uriLenOffset + 4;
  if (uriLen <= 0 || data.length < start + uriLen) return null;
  const uri = cleanSymbol(new TextDecoder().decode(data.slice(start, start + uriLen)));
  return uri || null;
}

type ParsedMintExtensions = Array<{
  extension?: string;
  state?: { uri?: string; metadataAddress?: string };
}>;

function uriFromParsedAccount(data: unknown): string | null {
  if (!data || typeof data !== "object" || !("parsed" in data)) return null;
  const parsed = (data as { parsed?: { info?: { uri?: string; extensions?: ParsedMintExtensions } } }).parsed;
  const direct = parsed?.info?.uri ? cleanSymbol(parsed.info.uri) : "";
  if (direct) return direct;
  const meta = parsed?.info?.extensions?.find((ext) => ext.extension === "tokenMetadata");
  const uri = meta?.state?.uri ? cleanSymbol(meta.state.uri) : "";
  return uri || null;
}

function metadataPointerFromParsedAccount(data: unknown): PublicKey | null {
  if (!data || typeof data !== "object" || !("parsed" in data)) return null;
  const parsed = (data as { parsed?: { info?: { extensions?: ParsedMintExtensions } } }).parsed;
  const pointer = parsed?.info?.extensions?.find((ext) => ext.extension === "metadataPointer");
  const address = pointer?.state?.metadataAddress?.trim();
  if (!address) return null;
  try {
    return new PublicKey(address);
  } catch {
    return null;
  }
}

export async function fetchMintMetadataUri(connection: Connection, mint: PublicKey): Promise<string | null> {
  try {
    const parsed = await connection.getParsedAccountInfo(mint);
    const data = parsed.value?.data;
    const onMint = uriFromParsedAccount(data);
    if (onMint) return onMint;
    const pointer = metadataPointerFromParsedAccount(data);
    if (pointer && !pointer.equals(mint)) {
      const pointed = await connection.getParsedAccountInfo(pointer);
      const pointedUri = uriFromParsedAccount(pointed.value?.data);
      if (pointedUri) return pointedUri;
    }
  } catch {
    // Fall through to Metaplex metadata.
  }
  try {
    const meta = await connection.getAccountInfo(metadataPda(mint));
    if (meta?.data) return readMetaplexUri(meta.data);
  } catch {
    return null;
  }
  return null;
}

export type PoolView = {
  address: PublicKey;
  poolId: number;
  creator: PublicKey;
  stakeMint: PublicKey;
  rewardMint: PublicKey;
  stakeVault: PublicKey;
  rewardVault: PublicKey;
  stakeTokenProgram: PublicKey;
  rewardTokenProgram: PublicKey;
  autoCompound: boolean;
  isOfficial: boolean;
  totalStaked: bigint;
  accRewardPerShare: bigint;
  rewardPerSecond: bigint;
  rewardFunded: bigint;
  rewardEmitted: bigint;
  rewardPaidOut: bigint;
  startTime: number;
  endTime: number;
  lastUpdateTime: number;
  name: string;
  stakeDecimals: number;
  rewardDecimals: number;
  stakeSymbol: string;
  rewardSymbol: string;
  rewardVaultAmount: bigint;
  stakeVaultAmount: bigint;
};

export type PositionView = {
  amount: bigint;
  rewardDebt: bigint;
};

export function getConnection() {
  return new Connection(rpcUrl(), "confirmed");
}

export function getTokenConnection() {
  return new Connection(tokenRpcUrl(), "confirmed");
}

export function getProgram(connection: Connection, wallet?: WalletLike) {
  const dummy: AnchorProvider["wallet"] = {
    publicKey: PublicKey.default,
    signTransaction: async (tx) => tx,
    signAllTransactions: async (txs) => txs,
  };
  const resolved =
    wallet?.publicKey && wallet.signTransaction && wallet.signAllTransactions
      ? (wallet as AnchorProvider["wallet"])
      : dummy;
  const provider = new AnchorProvider(connection, resolved, {
    commitment: "confirmed",
  });
  return new Program(idl as Idl, provider);
}

function accountsOf(program: Program<Idl>): AccountClient {
  return program.account as unknown as AccountClient;
}

export function configPda() {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("config")], PROGRAM_ID)[0];
}

function u64le(value: number): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, BigInt(value), true);
  return buf;
}

export function poolPda(poolId: number) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("pool"), u64le(poolId)], PROGRAM_ID)[0];
}

export function stakeVaultPda(pool: PublicKey) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("stake_vault"), pool.toBytes()], PROGRAM_ID)[0];
}

export function rewardVaultPda(pool: PublicKey) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("reward_vault"), pool.toBytes()], PROGRAM_ID)[0];
}

export function positionPda(pool: PublicKey, owner: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("position"), pool.toBytes(), owner.toBytes()],
    PROGRAM_ID
  )[0];
}

export async function detectMint(connection: Connection, mint: PublicKey): Promise<MintInfo> {
  const info = await connection.getAccountInfo(mint);
  if (!info) throw new Error("That token could not be found");
  const tokenProgram = info.owner;
  if (!tokenProgram.equals(TOKEN_PROGRAM_ID) && !tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
    throw new Error("That token type is not supported");
  }
  const mintInfo = await getMint(connection, mint, "confirmed", tokenProgram);
  if (tokenProgram.equals(TOKEN_2022_PROGRAM_ID)) {
    const extensions = getExtensionTypes(mintInfo.tlvData);
    if (extensions.some((ext) => !SUPPORTED_TOKEN_2022_EXTENSIONS.has(ext))) {
      throw new Error("This Token-2022 coin uses a feature Syrup cannot stake.");
    }
  }
  let symbol = mint.toBase58().slice(0, 4);
  let name = "";
  try {
    const parsed = await connection.getParsedAccountInfo(mint);
    const data = parsed.value?.data;
    if (data && typeof data === "object" && "parsed" in data) {
      const extensions = (data.parsed as { info?: { extensions?: Array<{ extension?: string; state?: { symbol?: string; name?: string; uri?: string } }> } }).info?.extensions;
      const meta = extensions?.find((ext) => ext.extension === "tokenMetadata");
      if (meta?.state?.symbol) symbol = cleanSymbol(meta.state.symbol) || symbol;
      if (meta?.state?.name) name = cleanSymbol(meta.state.name);
    }
  } catch {
    // keep fallback symbol
  }
  if (symbol === mint.toBase58().slice(0, 4) || !name) {
    try {
      const meta = await connection.getAccountInfo(metadataPda(mint));
      if (meta?.data) {
        const parsedSymbol = readMetaplexSymbol(meta.data);
        const parsedName = readMetaplexName(meta.data);
        if (parsedSymbol) symbol = parsedSymbol;
        if (parsedName) name = parsedName;
      }
    } catch {
      // keep fallback symbol
    }
  }
  return { address: mint, decimals: mintInfo.decimals, tokenProgram, symbol, name: name || symbol, kind: tokenKind(tokenProgram) };
}

async function tokenAmount(connection: Connection, address: PublicKey): Promise<bigint> {
  try {
    const info = await connection.getAccountInfo(address);
    if (info?.data && info.data.length >= 72) {
      const bytes = info.data;
      return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(64, true);
    }
  } catch {
    /* fall through to the indexed balance RPC */
  }
  try {
    const bal = await connection.getTokenAccountBalance(address);
    return BigInt(bal.value.amount);
  } catch {
    return 0n;
  }
}

async function loadPoolAccounts(
  connection: Connection
): Promise<Array<{ publicKey: PublicKey; account: Record<string, unknown> }>> {
  const program = getProgram(connection);
  const client = accountsOf(program);
  const found = new Map<string, { publicKey: PublicKey; account: Record<string, unknown> }>();
  const config = await fetchConfig(connection);
  const poolCount = config ? Number(config.poolCount || 0) : 0;
  const official = config?.officialPool as PublicKey | undefined;
  const addresses: PublicKey[] = [];

  for (let poolId = 0; poolId < poolCount; poolId++) {
    addresses.push(poolPda(poolId));
  }
  if (official && !official.equals(PublicKey.default) && !addresses.some((address) => address.equals(official))) {
    addresses.push(official);
  }
  if (addresses.length === 0) {
    addresses.push(poolPda(0));
  }

  for (const address of addresses) {
    try {
      const account = await client.pool.fetch(address);
      found.set(address.toBase58(), { publicKey: address, account });
    } catch {
      /* pool id may be unused */
    }
  }

  if (found.size === 0) {
    try {
      for (const item of await client.pool.all()) {
        found.set(item.publicKey.toBase58(), item);
      }
    } catch {
      /* public RPC providers often block getProgramAccounts */
    }
  }

  return [...found.values()];
}

export async function fetchConfig(connection: Connection): Promise<any | null> {
  const program = getProgram(connection);
  try {
    return await accountsOf(program).globalConfig.fetch(configPda());
  } catch {
    return null;
  }
}

export function configSyrupMint(config: Record<string, unknown> | null): PublicKey | null {
  const mint = config?.syrupMint as PublicKey | undefined;
  if (!mint || mint.equals(PublicKey.default)) return null;
  return mint;
}

export function configSyrupPriceE8(config: Record<string, unknown> | null): bigint {
  const price = config?.syrupUsdPriceE8 as BN | undefined;
  if (!price) return 0n;
  return BigInt(price.toString());
}

export async function fetchPools(connection: Connection): Promise<PoolView[]> {
  let raw: Array<{ publicKey: PublicKey; account: Record<string, unknown> }> = [];
  try {
    raw = await loadPoolAccounts(connection);
  } catch {
    return [];
  }
  const pools: PoolView[] = [];
  for (const item of raw) {
    const acc = item.account;
    const stakeMint = acc.stakeMint as PublicKey;
    const rewardMint = acc.rewardMint as PublicKey;
    let stakeDecimals = 6;
    let rewardDecimals = 6;
    const syrupMint = configuredSyrupMint();
    const isSyrup = (mint: PublicKey) =>
      mint.toBase58() === SYRUP_CA || Boolean(syrupMint && mint.equals(syrupMint));
    let stakeSymbol = isSyrup(stakeMint) ? "SYRUP" : stakeMint.toBase58().slice(0, 4);
    let rewardSymbol = isSyrup(rewardMint) ? "SYRUP" : rewardMint.toBase58().slice(0, 4);
    try {
      const stake = await detectMint(getTokenConnection(), stakeMint);
      stakeDecimals = stake.decimals;
      stakeSymbol = isSyrup(stakeMint) ? "SYRUP" : stake.symbol;
    } catch {
      /* ignore */
    }
    try {
      const reward = await detectMint(getTokenConnection(), rewardMint);
      rewardDecimals = reward.decimals;
      rewardSymbol = isSyrup(rewardMint) ? "SYRUP" : reward.symbol;
    } catch {
      /* ignore */
    }
    pools.push({
      address: item.publicKey,
      poolId: Number(acc.poolId),
      creator: acc.creator as PublicKey,
      stakeMint,
      rewardMint,
      stakeVault: acc.stakeVault as PublicKey,
      rewardVault: acc.rewardVault as PublicKey,
      stakeTokenProgram: acc.stakeTokenProgram as PublicKey,
      rewardTokenProgram: acc.rewardTokenProgram as PublicKey,
      autoCompound: Boolean(acc.autoCompound),
      isOfficial: Boolean(acc.isOfficial),
      totalStaked: BigInt((acc.totalStaked as BN).toString()),
      accRewardPerShare: BigInt((acc.accRewardPerShare as BN).toString()),
      rewardPerSecond: BigInt((acc.rewardPerSecond as BN).toString()),
      rewardFunded: BigInt((acc.rewardFunded as BN).toString()),
      rewardEmitted: BigInt((acc.rewardEmitted as BN).toString()),
      rewardPaidOut: BigInt((acc.rewardPaidOut as BN).toString()),
      startTime: Number(acc.startTime),
      endTime: Number(acc.endTime),
      lastUpdateTime: Number(acc.lastUpdateTime),
      name: decodeName(acc.name as number[]),
      stakeDecimals,
      rewardDecimals,
      stakeSymbol,
      rewardSymbol,
      rewardVaultAmount: await tokenAmount(connection, acc.rewardVault as PublicKey),
      stakeVaultAmount: await tokenAmount(connection, acc.stakeVault as PublicKey),
    });
  }
  return pools.sort((a, b) => Number(b.isOfficial) - Number(a.isOfficial) || a.poolId - b.poolId);
}

export async function fetchPosition(connection: Connection, pool: PublicKey, owner: PublicKey): Promise<PositionView | null> {
  const program = getProgram(connection);
  try {
    const pos = await accountsOf(program).userPosition.fetch(positionPda(pool, owner));
    return {
      amount: BigInt(pos.amount.toString()),
      rewardDebt: BigInt(pos.rewardDebt.toString()),
    };
  } catch {
    return null;
  }
}

async function ensureAtaIx(
  connection: Connection,
  payer: PublicKey,
  mint: PublicKey,
  owner: PublicKey,
  tokenProgram: PublicKey
): Promise<{ ata: PublicKey; ix?: TransactionInstruction }> {
  const ata = getAssociatedTokenAddressSync(mint, owner, false, tokenProgram, ASSOCIATED_TOKEN_PROGRAM_ID);
  const info = await connection.getAccountInfo(ata);
  if (info) return { ata };
  return {
    ata,
    ix: createAssociatedTokenAccountInstruction(payer, ata, owner, mint, tokenProgram, ASSOCIATED_TOKEN_PROGRAM_ID),
  };
}

export async function createCommunityPool(params: {
  connection: Connection;
  wallet: WalletLike;
  stakeMint: PublicKey;
  rewardMint: PublicKey;
  rewardAmount: bigint;
  durationSeconds: number;
  autoCompound: boolean;
  name: string;
}) {
  const { connection, wallet } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const config = await fetchConfig(connection);
  if (!config) throw new Error("Pools are not available right now. Please try again later.");
  const syrupMint = configSyrupMint(config);
  if (!syrupMint) throw new Error("Community pool creation is paused until $SYRUP is listed.");
  const priceE8 = configSyrupPriceE8(config);
  if (priceE8 <= 0n) throw new Error("Pool creation is paused until a SYRUP price is available.");
  const stake = await detectMint(connection, params.stakeMint);
  const reward = await detectMint(connection, params.rewardMint);
  const syrup = await detectMint(connection, syrupMint);
  const burnAmount = syrupRawForCreatePool(priceE8, syrup.decimals);
  const poolId = Number(config.poolCount);
  const pool = poolPda(poolId);
  const creatorReward = await ensureAtaIx(connection, wallet.publicKey, reward.address, wallet.publicKey, reward.tokenProgram);
  const creatorSyrup = syrup.address.equals(reward.address)
    ? creatorReward
    : await ensureAtaIx(connection, wallet.publicKey, syrup.address, wallet.publicKey, syrup.tokenProgram);
  const syrupBalance = await tokenAmount(connection, creatorSyrup.ata);
  const rewardBalance = await tokenAmount(connection, creatorReward.ata);
  const neededSyrup = syrup.address.equals(reward.address) ? burnAmount + params.rewardAmount : burnAmount;
  if (syrupBalance < neededSyrup) {
    throw new Error("You need enough SYRUP to burn $100 worth and fund this pool.");
  }
  if (!syrup.address.equals(reward.address) && rewardBalance < params.rewardAmount) {
    throw new Error("You need enough reward tokens to fund this pool.");
  }
  const program = getProgram(connection, wallet);
  const builder = program.methods
    .createPool(
      new BN(poolId),
      new BN(params.rewardAmount.toString()),
      new BN(0),
      new BN(params.durationSeconds),
      params.autoCompound,
      params.name
    )
    .accounts({
      creator: wallet.publicKey,
      config: configPda(),
      treasury: config.treasury,
      pool,
      stakeMint: stake.address,
      rewardMint: reward.address,
      stakeVault: stakeVaultPda(pool),
      rewardVault: rewardVaultPda(pool),
      creatorReward: creatorReward.ata,
      stakeTokenProgram: stake.tokenProgram,
      rewardTokenProgram: reward.tokenProgram,
      systemProgram: SystemProgram.programId,
      syrupMint: syrup.address,
      creatorSyrup: creatorSyrup.ata,
      syrupTokenProgram: syrup.tokenProgram,
    });
  const ixs = [creatorReward.ix, syrup.address.equals(reward.address) ? undefined : creatorSyrup.ix].filter(
    Boolean
  ) as TransactionInstruction[];
  if (ixs.length) builder.preInstructions(ixs);
  await builder.rpc();
  return pool;
}

export async function stakeTokens(params: {
  connection: Connection;
  wallet: WalletLike;
  pool: PoolView;
  amount: bigint;
}) {
  const { connection, wallet, pool } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const userStake = await ensureAtaIx(connection, wallet.publicKey, pool.stakeMint, wallet.publicKey, pool.stakeTokenProgram);
  const userReward = pool.stakeMint.equals(pool.rewardMint)
    ? userStake
    : await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const ixs = [userStake.ix, userReward.ix].filter(Boolean) as TransactionInstruction[];
  const program = getProgram(connection, wallet);
  const builder = program.methods.stake(new BN(pool.poolId), new BN(params.amount.toString())).accounts({
    user: wallet.publicKey,
    config: configPda(),
    pool: pool.address,
    position: positionPda(pool.address, wallet.publicKey),
    stakeMint: pool.stakeMint,
    rewardMint: pool.rewardMint,
    stakeVault: pool.stakeVault,
    rewardVault: pool.rewardVault,
    userStake: userStake.ata,
    userReward: userReward.ata,
    stakeTokenProgram: pool.stakeTokenProgram,
    rewardTokenProgram: pool.rewardTokenProgram,
    systemProgram: SystemProgram.programId,
  });
  if (ixs.length) builder.preInstructions(ixs);
  await builder.rpc();
}

export async function unstakeTokens(params: {
  connection: Connection;
  wallet: WalletLike;
  pool: PoolView;
  amount: bigint | "all";
}) {
  const { connection, wallet, pool } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const userStake = await ensureAtaIx(connection, wallet.publicKey, pool.stakeMint, wallet.publicKey, pool.stakeTokenProgram);
  const userReward = pool.stakeMint.equals(pool.rewardMint)
    ? userStake
    : await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const program = getProgram(connection, wallet);
  const amount = params.amount === "all" ? new BN("18446744073709551615") : new BN(params.amount.toString());
  const builder = program.methods.unstake(new BN(pool.poolId), amount).accounts({
    user: wallet.publicKey,
    pool: pool.address,
    position: positionPda(pool.address, wallet.publicKey),
    stakeMint: pool.stakeMint,
    rewardMint: pool.rewardMint,
    stakeVault: pool.stakeVault,
    rewardVault: pool.rewardVault,
    userStake: userStake.ata,
    userReward: userReward.ata,
    stakeTokenProgram: pool.stakeTokenProgram,
    rewardTokenProgram: pool.rewardTokenProgram,
  });
  const ixs = [userStake.ix, pool.stakeMint.equals(pool.rewardMint) ? undefined : userReward.ix].filter(
    Boolean
  ) as TransactionInstruction[];
  if (ixs.length) builder.preInstructions(ixs);
  await builder.rpc();
}

export async function harvestPool(connection: Connection, wallet: WalletLike, pool: PoolView) {
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const userReward = await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const program = getProgram(connection, wallet);
  const builder = program.methods.harvest(new BN(pool.poolId)).accounts({
    user: wallet.publicKey,
    pool: pool.address,
    position: positionPda(pool.address, wallet.publicKey),
    rewardMint: pool.rewardMint,
    rewardVault: pool.rewardVault,
    userReward: userReward.ata,
    rewardTokenProgram: pool.rewardTokenProgram,
  });
  if (userReward.ix) builder.preInstructions([userReward.ix]);
  await builder.rpc();
}

export async function compoundPool(connection: Connection, wallet: WalletLike, pool: PoolView) {
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const program = getProgram(connection, wallet);
  await program.methods.compound(new BN(pool.poolId)).accounts({
    user: wallet.publicKey,
    pool: pool.address,
    position: positionPda(pool.address, wallet.publicKey),
    stakeMint: pool.stakeMint,
    stakeVault: pool.stakeVault,
    rewardVault: pool.rewardVault,
    stakeTokenProgram: pool.stakeTokenProgram,
  }).rpc();
}

export async function fundPoolRewards(params: {
  connection: Connection;
  wallet: WalletLike;
  pool: PoolView;
  amount: bigint;
  extendSeconds: number;
}) {
  const { connection, wallet, pool } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const ata = await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const program = getProgram(connection, wallet);
  const builder = program.methods
    .fundPool(new BN(pool.poolId), new BN(params.amount.toString()), new BN(params.extendSeconds))
    .accounts({
      creator: wallet.publicKey,
      config: configPda(),
      pool: pool.address,
      rewardMint: pool.rewardMint,
      rewardVault: pool.rewardVault,
      creatorReward: ata.ata,
      rewardTokenProgram: pool.rewardTokenProgram,
    });
  if (ata.ix) builder.preInstructions([ata.ix]);
  await builder.rpc();
}

export async function contributePoolRewards(params: {
  connection: Connection;
  wallet: WalletLike;
  pool: PoolView;
  amount: bigint;
}) {
  const { connection, wallet, pool } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const ata = await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const program = getProgram(connection, wallet);
  const builder = program.methods
    .contribute(new BN(pool.poolId), new BN(params.amount.toString()))
    .accounts({
      contributor: wallet.publicKey,
      config: configPda(),
      pool: pool.address,
      rewardMint: pool.rewardMint,
      rewardVault: pool.rewardVault,
      contributorReward: ata.ata,
      rewardTokenProgram: pool.rewardTokenProgram,
    });
  if (ata.ix) builder.preInstructions([ata.ix]);
  await builder.rpc();
}

export async function createOfficialPool(params: {
  connection: Connection;
  wallet: WalletLike;
  rewardAmount: bigint;
  durationSeconds: number;
}) {
  const { connection, wallet } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const config = await fetchConfig(connection);
  if (!config) throw new Error("The official pool is not available right now.");
  const mint = configSyrupMint(config) || configuredSyrupMint();
  if (!mint) throw new Error("The official $SYRUP pool is not live yet.");
  const detected = await detectMint(connection, mint);
  const poolId = Number(config.poolCount);
  const pool = poolPda(poolId);
  const ata = await ensureAtaIx(connection, wallet.publicKey, mint, wallet.publicKey, detected.tokenProgram);
  const program = getProgram(connection, wallet);
  const builder = program.methods
    .createOfficialPool(new BN(poolId), new BN(params.rewardAmount.toString()), new BN(0), new BN(params.durationSeconds), "Syrup")
    .accounts({
      admin: wallet.publicKey,
      config: configPda(),
      pool,
      syrupMint: mint,
      stakeVault: stakeVaultPda(pool),
      rewardVault: rewardVaultPda(pool),
      adminSyrup: ata.ata,
      tokenProgram: detected.tokenProgram,
      systemProgram: SystemProgram.programId,
    });
  if (ata.ix) builder.preInstructions([ata.ix]);
  await builder.rpc();
}

export async function withdrawOfficialSurplus(params: {
  connection: Connection;
  wallet: WalletLike;
  pool: PoolView;
  amount: bigint | "all";
}) {
  const { connection, wallet, pool } = params;
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const ata = await ensureAtaIx(connection, wallet.publicKey, pool.rewardMint, wallet.publicKey, pool.rewardTokenProgram);
  const program = getProgram(connection, wallet);
  const amount = params.amount === "all" ? new BN("18446744073709551615") : new BN(params.amount.toString());
  const builder = program.methods.withdrawOfficialSurplus(new BN(pool.poolId), amount).accounts({
    admin: wallet.publicKey,
    config: configPda(),
    pool: pool.address,
    syrupMint: pool.rewardMint,
    rewardVault: pool.rewardVault,
    stakeVault: pool.stakeVault,
    adminSyrup: ata.ata,
    tokenProgram: pool.rewardTokenProgram,
  });
  if (ata.ix) builder.preInstructions([ata.ix]);
  await builder.rpc();
}

export async function setSyrupPrice(connection: Connection, wallet: WalletLike, usdPriceE8: bigint) {
  if (!wallet.publicKey) throw new Error("Connect a wallet");
  const program = getProgram(connection, wallet);
  await program.methods.setSyrupPrice(new BN(usdPriceE8.toString())).accounts({
    admin: wallet.publicKey,
    config: configPda(),
  }).rpc();
}
