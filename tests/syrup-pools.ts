import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
  getMint,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { assert } from "chai";
import idl from "../target/idl/syrup_pools.json";

const PROGRAM_ID = new PublicKey("14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE");

function u64le(n: number | BN) {
  return new BN(n).toArrayLike(Buffer, "le", 8);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("syrup-pools", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const admin = (provider.wallet as anchor.Wallet).payer;

  const configPda = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0];

  let syrupMint: PublicKey;
  let memeMint: PublicKey;
  let rewardMint: PublicKey;
  let adminSyrup: PublicKey;
  let creatorSyrup: PublicKey;
  let creator: Keypair;
  const CREATE_BURN = 100_000_000n;
  let userA: Keypair;
  let userB: Keypair;
  let attacker: Keypair;

  const poolPda = (poolId: number) =>
    PublicKey.findProgramAddressSync([Buffer.from("pool"), u64le(poolId)], PROGRAM_ID)[0];
  const stakeVaultPda = (pool: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("stake_vault"), pool.toBuffer()], PROGRAM_ID)[0];
  const rewardVaultPda = (pool: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("reward_vault"), pool.toBuffer()], PROGRAM_ID)[0];
  const positionPda = (pool: PublicKey, owner: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("position"), pool.toBuffer(), owner.toBuffer()],
      PROGRAM_ID
    )[0];

  async function airdrop(pubkey: PublicKey, sol = 5) {
    const sig = await provider.connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(sig, "confirmed");
  }

  async function tokenBalance(ata: PublicKey) {
    const acc = await getAccount(provider.connection, ata);
    return acc.amount;
  }

  before(async () => {
    creator = Keypair.generate();
    userA = Keypair.generate();
    userB = Keypair.generate();
    attacker = Keypair.generate();
    await airdrop(admin.publicKey, 20);
    await airdrop(creator.publicKey);
    await airdrop(userA.publicKey);
    await airdrop(userB.publicKey);
    await airdrop(attacker.publicKey);

    syrupMint = await createMint(provider.connection, admin, admin.publicKey, null, 6);
    memeMint = await createMint(provider.connection, creator, creator.publicKey, null, 6);
    rewardMint = await createMint(provider.connection, creator, creator.publicKey, null, 6);

    adminSyrup = (
      await getOrCreateAssociatedTokenAccount(provider.connection, admin, syrupMint, admin.publicKey)
    ).address;
    await mintTo(provider.connection, admin, syrupMint, adminSyrup, admin, 10_000_000_000_000);

    for (const user of [userA, userB, attacker]) {
      const ata = await getOrCreateAssociatedTokenAccount(
        provider.connection,
        admin,
        syrupMint,
        user.publicKey
      );
      await mintTo(provider.connection, admin, syrupMint, ata.address, admin, 1_000_000_000_000);
    }
  });

  it("initializes config", async () => {
    await program.methods
      .initializeConfig(new BN(0), new BN(0))
      .accounts({
        admin: admin.publicKey,
        treasury: admin.publicKey,
        config: configPda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const config = await program.account.globalConfig.fetch(configPda);
    assert.equal(config.admin.toBase58(), admin.publicKey.toBase58());
    assert.equal(config.poolCount.toNumber(), 0);
    assert.equal(config.syrupMint.toBase58(), PublicKey.default.toBase58());
  });

  it("rejects community pool creation without a sufficient SYRUP burn", async () => {
    const creatorReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, rewardMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, rewardMint, creatorReward, creator, 1_000_000_000);
    creatorSyrup = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, syrupMint, creator.publicKey)
    ).address;

    const poolId = 0;
    const pool = poolPda(poolId);
    const createAccounts = {
      creator: creator.publicKey,
      config: configPda,
      treasury: admin.publicKey,
      pool,
      stakeMint: memeMint,
      rewardMint,
      stakeVault: stakeVaultPda(pool),
      rewardVault: rewardVaultPda(pool),
      creatorReward,
      stakeTokenProgram: TOKEN_PROGRAM_ID,
      rewardTokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      syrupMint,
      creatorSyrup,
      syrupTokenProgram: TOKEN_PROGRAM_ID,
    };

    try {
      await program.methods
        .createPool(new BN(poolId), new BN(600_000_000), new BN(0), new BN(12), false, "MEME farm")
        .accounts(createAccounts)
        .signers([creator])
        .rpc();
      assert.fail("create must fail before SYRUP mint and burn are ready");
    } catch (err) {
      assert.ok(err);
    }
    assert.isNull(await provider.connection.getAccountInfo(pool));

    await program.methods
      .updateConfig(syrupMint, null, null, null, null, null)
      .accounts({ admin: admin.publicKey, config: configPda })
      .rpc();
    await program.methods
      .setSyrupPrice(new BN(100_000_000))
      .accounts({ admin: admin.publicKey, config: configPda })
      .rpc();

    await mintTo(provider.connection, admin, syrupMint, creatorSyrup, admin, Number(CREATE_BURN - 1n));
    const supplyBeforeShort = (await getMint(provider.connection, syrupMint)).supply;
    try {
      await program.methods
        .createPool(new BN(poolId), new BN(600_000_000), new BN(0), new BN(12), false, "MEME farm")
        .accounts(createAccounts)
        .signers([creator])
        .rpc();
      assert.fail("create must fail when burned SYRUP is worth less than $100");
    } catch (err) {
      assert.ok(err);
    }
    assert.isNull(await provider.connection.getAccountInfo(pool));
    assert.equal((await getMint(provider.connection, syrupMint)).supply.toString(), supplyBeforeShort.toString());

    await mintTo(provider.connection, admin, syrupMint, creatorSyrup, admin, 10_000_000_000);
  });

  it("creates a community pool, stakes, accrues, harvests, and unstakes", async () => {
    const creatorMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, memeMint, creator.publicKey)
    ).address;
    const creatorReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, rewardMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, memeMint, creatorMeme, creator, 5_000_000_000);
    await mintTo(provider.connection, creator, rewardMint, creatorReward, creator, 1_000_000_000);

    const userMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, memeMint, userA.publicKey)
    ).address;
    const userReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, rewardMint, userA.publicKey)
    ).address;
    await mintTo(provider.connection, creator, memeMint, userMeme, creator, 2_000_000_000);

    const poolId = 0;
    const pool = poolPda(poolId);
    const supplyBefore = (await getMint(provider.connection, syrupMint)).supply;
    await program.methods
      .createPool(new BN(poolId), new BN(600_000_000), new BN(0), new BN(12), false, "MEME farm")
      .accounts({
        creator: creator.publicKey,
        config: configPda,
        treasury: admin.publicKey,
        pool,
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        creatorReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        syrupMint,
        creatorSyrup,
        syrupTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();

    const created = await program.account.pool.fetch(pool);
    assert.equal(created.isOfficial, false);
    assert.equal(created.totalStaked.toNumber(), 0);
    assert.equal((await tokenBalance(rewardVaultPda(pool))).toString(), "600000000");
    assert.equal(((await getMint(provider.connection, syrupMint)).supply - supplyBefore).toString(), `-${CREATE_BURN.toString()}`);

    await program.methods
      .stake(new BN(poolId), new BN(1_000_000_000))
      .accounts({
        user: userA.publicKey,
        config: configPda,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userMeme,
        userReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([userA])
      .rpc();

    await sleep(4000);
    await program.methods
      .updatePoolAccounting(new BN(poolId))
      .accounts({ pool })
      .rpc();

    const beforeHarvest = await tokenBalance(userReward);
    await program.methods
      .harvest(new BN(poolId))
      .accounts({
        user: userA.publicKey,
        pool,
        position: positionPda(pool, userA.publicKey),
        rewardMint,
        rewardVault: rewardVaultPda(pool),
        userReward,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([userA])
      .rpc();
    const afterHarvest = await tokenBalance(userReward);
    assert.isTrue(afterHarvest > beforeHarvest, "harvest should pay rewards");

    const beforeUnstake = await tokenBalance(userMeme);
    await program.methods
      .unstake(new BN(poolId), new BN("18446744073709551615"))
      .accounts({
        user: userA.publicKey,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userMeme,
        userReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([userA])
      .rpc();
    const afterUnstake = await tokenBalance(userMeme);
    assert.equal((afterUnstake - beforeUnstake).toString(), "1000000000");
  });

  it("lets a second user earn a proportional share", async () => {
    const poolId = 1;
    const pool = poolPda(poolId);
    const creatorMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, memeMint, creator.publicKey)
    ).address;
    const creatorReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, rewardMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, rewardMint, creatorReward, creator, 800_000_000);

    await program.methods
      .createPool(new BN(poolId), new BN(800_000_000), new BN(0), new BN(16), false, "share pool")
      .accounts({
        creator: creator.publicKey,
        config: configPda,
        treasury: admin.publicKey,
        pool,
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        creatorReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        syrupMint,
        creatorSyrup,
        syrupTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();

    const aMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, memeMint, userA.publicKey)
    ).address;
    const bMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userB, memeMint, userB.publicKey)
    ).address;
    const aReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, rewardMint, userA.publicKey)
    ).address;
    const bReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userB, rewardMint, userB.publicKey)
    ).address;
    await mintTo(provider.connection, creator, memeMint, aMeme, creator, 1_000_000_000);
    await mintTo(provider.connection, creator, memeMint, bMeme, creator, 1_000_000_000);

    const stakeAccounts = (user: Keypair, userStake: PublicKey, userReward: PublicKey) => ({
      user: user.publicKey,
      config: configPda,
      pool,
      position: positionPda(pool, user.publicKey),
      stakeMint: memeMint,
      rewardMint,
      stakeVault: stakeVaultPda(pool),
      rewardVault: rewardVaultPda(pool),
      userStake,
      userReward,
      stakeTokenProgram: TOKEN_PROGRAM_ID,
      rewardTokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    });

    await program.methods.stake(new BN(poolId), new BN(1_000_000_000)).accounts(stakeAccounts(userA, aMeme, aReward)).signers([userA]).rpc();
    await program.methods.stake(new BN(poolId), new BN(1_000_000_000)).accounts(stakeAccounts(userB, bMeme, bReward)).signers([userB]).rpc();
    await sleep(4000);

    const aBefore = await tokenBalance(aReward);
    const bBefore = await tokenBalance(bReward);
    await program.methods.harvest(new BN(poolId)).accounts({
      user: userA.publicKey,
      pool,
      position: positionPda(pool, userA.publicKey),
      rewardMint,
      rewardVault: rewardVaultPda(pool),
      userReward: aReward,
      rewardTokenProgram: TOKEN_PROGRAM_ID,
    }).signers([userA]).rpc();
    await program.methods.harvest(new BN(poolId)).accounts({
      user: userB.publicKey,
      pool,
      position: positionPda(pool, userB.publicKey),
      rewardMint,
      rewardVault: rewardVaultPda(pool),
      userReward: bReward,
      rewardTokenProgram: TOKEN_PROGRAM_ID,
    }).signers([userB]).rpc();
    const aGain = (await tokenBalance(aReward)) - aBefore;
    const bGain = (await tokenBalance(bReward)) - bBefore;
    assert.isTrue(aGain > 0n && bGain > 0n);
    const ratio = Number(aGain) / Number(bGain);
    assert.isTrue(ratio > 0.4 && ratio < 2.5, `expected similar shares, got ${ratio}`);
  });

  it("compounds when stake mint equals reward mint", async () => {
    const poolId = 2;
    const pool = poolPda(poolId);
    const creatorMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, memeMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, memeMint, creatorMeme, creator, 2_000_000_000);

    await program.methods
      .createPool(new BN(poolId), new BN(500_000_000), new BN(0), new BN(16), true, "auto meme")
      .accounts({
        creator: creator.publicKey,
        config: configPda,
        treasury: admin.publicKey,
        pool,
        stakeMint: memeMint,
        rewardMint: memeMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        creatorReward: creatorMeme,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        syrupMint,
        creatorSyrup,
        syrupTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();

    const userMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, memeMint, userA.publicKey)
    ).address;
    await program.methods
      .stake(new BN(poolId), new BN(1_000_000_000))
      .accounts({
        user: userA.publicKey,
        config: configPda,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: memeMint,
        rewardMint: memeMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userMeme,
        userReward: userMeme,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([userA])
      .rpc();

    await sleep(4000);
    await program.methods
      .compound(new BN(poolId))
      .accounts({
        user: userA.publicKey,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: memeMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        stakeTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([userA])
      .rpc();

    const position = await program.account.userPosition.fetch(positionPda(pool, userA.publicKey));
    assert.isTrue(position.amount.gt(new BN(1_000_000_000)), "compound should increase stake");
  });

  it("rejects unstaking someone else's position and draining the vault", async () => {
    const poolId = 1;
    const pool = poolPda(poolId);
    const attackerMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, attacker, memeMint, attacker.publicKey)
    ).address;
    const attackerReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, attacker, rewardMint, attacker.publicKey)
    ).address;
    await mintTo(provider.connection, creator, memeMint, attackerMeme, creator, 10_000_000);

    try {
      await program.methods
        .unstake(new BN(poolId), new BN(1))
        .accounts({
          user: attacker.publicKey,
          pool,
          position: positionPda(pool, userA.publicKey),
          stakeMint: memeMint,
          rewardMint,
          stakeVault: stakeVaultPda(pool),
          rewardVault: rewardVaultPda(pool),
          userStake: attackerMeme,
          userReward: attackerReward,
          stakeTokenProgram: TOKEN_PROGRAM_ID,
          rewardTokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([attacker])
        .rpc();
      assert.fail("attacker should not unstake another user");
    } catch (err) {
      assert.ok(err);
    }

    const vaultBefore = await tokenBalance(stakeVaultPda(pool));
    try {
      await program.methods
        .unstake(new BN(poolId), new BN(vaultBefore.toString()))
        .accounts({
          user: attacker.publicKey,
          pool,
          position: positionPda(pool, attacker.publicKey),
          stakeMint: memeMint,
          rewardMint,
          stakeVault: stakeVaultPda(pool),
          rewardVault: rewardVaultPda(pool),
          userStake: attackerMeme,
          userReward: attackerReward,
          stakeTokenProgram: TOKEN_PROGRAM_ID,
          rewardTokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([attacker])
        .rpc();
      assert.fail("attacker should not drain vault");
    } catch (err) {
      assert.ok(err);
    }
    const vaultAfter = await tokenBalance(stakeVaultPda(pool));
    assert.equal(vaultAfter.toString(), vaultBefore.toString());
  });

  it("community creator can top up but cannot withdraw funded rewards", async () => {
    const poolId = 1;
    const pool = poolPda(poolId);
    const creatorReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, rewardMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, rewardMint, creatorReward, creator, 50_000_000);
    const vaultBefore = await tokenBalance(rewardVaultPda(pool));

    await program.methods
      .fundPool(new BN(poolId), new BN(50_000_000), new BN(0))
      .accounts({
        creator: creator.publicKey,
        config: configPda,
        pool,
        rewardMint,
        rewardVault: rewardVaultPda(pool),
        creatorReward,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();
    const vaultAfter = await tokenBalance(rewardVaultPda(pool));
    assert.equal((vaultAfter - vaultBefore).toString(), "50000000");

    try {
      await program.methods
        .withdrawOfficialSurplus(new BN(poolId), new BN(1))
        .accounts({
          admin: creator.publicKey,
          config: configPda,
          pool,
          syrupMint: rewardMint,
          rewardVault: rewardVaultPda(pool),
          stakeVault: stakeVaultPda(pool),
          adminSyrup: creatorReward,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([creator])
        .rpc();
      assert.fail("community creator must not withdraw rewards");
    } catch (err) {
      assert.ok(err);
    }
    assert.equal((await tokenBalance(rewardVaultPda(pool))).toString(), vaultAfter.toString());
  });

  it("does not lose user funds if a pool sits empty, and unstake works after end", async () => {
    const poolId = 3;
    const pool = poolPda(poolId);
    const creatorReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, creator, rewardMint, creator.publicKey)
    ).address;
    await mintTo(provider.connection, creator, rewardMint, creatorReward, creator, 200_000_000);

    await program.methods
      .createPool(new BN(poolId), new BN(200_000_000), new BN(0), new BN(8), false, "empty then stake")
      .accounts({
        creator: creator.publicKey,
        config: configPda,
        treasury: admin.publicKey,
        pool,
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        creatorReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        syrupMint,
        creatorSyrup,
        syrupTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();

    const funded = await tokenBalance(rewardVaultPda(pool));
    await sleep(2500);
    assert.equal((await tokenBalance(rewardVaultPda(pool))).toString(), funded.toString());

    const userMeme = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userB, memeMint, userB.publicKey)
    ).address;
    const userReward = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userB, rewardMint, userB.publicKey)
    ).address;
    await program.methods
      .stake(new BN(poolId), new BN(100_000_000))
      .accounts({
        user: userB.publicKey,
        config: configPda,
        pool,
        position: positionPda(pool, userB.publicKey),
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userMeme,
        userReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([userB])
      .rpc();

    await sleep(7000);
    const before = await tokenBalance(userMeme);
    await program.methods
      .unstake(new BN(poolId), new BN(100_000_000))
      .accounts({
        user: userB.publicKey,
        pool,
        position: positionPda(pool, userB.publicKey),
        stakeMint: memeMint,
        rewardMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userMeme,
        userReward,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([userB])
      .rpc();
    assert.equal(((await tokenBalance(userMeme)) - before).toString(), "100000000");
  });

  it("creates the official pool; admin can add/remove surplus but not staked principal", async () => {
    await program.methods
      .updateConfig(syrupMint, null, null, null, null, null)
      .accounts({ admin: admin.publicKey, config: configPda })
      .rpc();

    const config = await program.account.globalConfig.fetch(configPda);
    const poolId = config.poolCount.toNumber();
    const pool = poolPda(poolId);

    await program.methods
      .createOfficialPool(new BN(poolId), new BN(1_000_000_000), new BN(0), new BN(20), "Syrup")
      .accounts({
        admin: admin.publicKey,
        config: configPda,
        pool,
        syrupMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        adminSyrup,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const official = await program.account.pool.fetch(pool);
    assert.equal(official.isOfficial, true);

    await mintTo(provider.connection, admin, syrupMint, adminSyrup, admin, 100_000_000);
    await program.methods
      .fundPool(new BN(poolId), new BN(100_000_000), new BN(0))
      .accounts({
        creator: admin.publicKey,
        config: configPda,
        pool,
        rewardMint: syrupMint,
        rewardVault: rewardVaultPda(pool),
        creatorReward: adminSyrup,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    const userSyrup = (
      await getOrCreateAssociatedTokenAccount(provider.connection, userA, syrupMint, userA.publicKey)
    ).address;
    await program.methods
      .stake(new BN(poolId), new BN(200_000_000))
      .accounts({
        user: userA.publicKey,
        config: configPda,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: syrupMint,
        rewardMint: syrupMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userSyrup,
        userReward: userSyrup,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([userA])
      .rpc();

    await sleep(3000);
    const stakeVaultBefore = await tokenBalance(stakeVaultPda(pool));
    const rewardVaultBefore = await tokenBalance(rewardVaultPda(pool));

    try {
      await program.methods
        .withdrawOfficialSurplus(new BN(poolId), new BN(10_000_000))
        .accounts({
          admin: admin.publicKey,
          config: configPda,
          pool,
          syrupMint,
          rewardVault: rewardVaultPda(pool),
          stakeVault: stakeVaultPda(pool),
          adminSyrup,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
      assert.fail("admin must not withdraw funded rewards that are still committed to stakers");
    } catch (err) {
      assert.ok(err);
    }
    assert.equal((await tokenBalance(rewardVaultPda(pool))).toString(), rewardVaultBefore.toString());

    await mintTo(provider.connection, admin, syrupMint, adminSyrup, admin, 10_000_000);
    const { transfer } = await import("@solana/spl-token");
    await transfer(
      provider.connection,
      admin,
      adminSyrup,
      rewardVaultPda(pool),
      admin,
      10_000_000
    );

    const adminBefore = await tokenBalance(adminSyrup);
    const rewardBeforeSurplus = await tokenBalance(rewardVaultPda(pool));
    await program.methods
      .withdrawOfficialSurplus(new BN(poolId), new BN(10_000_000))
      .accounts({
        admin: admin.publicKey,
        config: configPda,
        pool,
        syrupMint,
        rewardVault: rewardVaultPda(pool),
        stakeVault: stakeVaultPda(pool),
        adminSyrup,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    assert.equal((await tokenBalance(stakeVaultPda(pool))).toString(), stakeVaultBefore.toString());
    assert.equal(
      ((await tokenBalance(adminSyrup)) - adminBefore).toString(),
      "10000000"
    );
    assert.equal(
      (rewardBeforeSurplus - (await tokenBalance(rewardVaultPda(pool)))).toString(),
      "10000000"
    );

    await program.methods
      .updatePoolAccounting(new BN(poolId))
      .accounts({ pool })
      .rpc();
    const officialAfter = await program.account.pool.fetch(pool);
    const reserved =
      BigInt(officialAfter.rewardEmitted.toString()) - BigInt(officialAfter.rewardPaidOut.toString());
    const committed =
      BigInt(officialAfter.rewardFunded.toString()) - BigInt(officialAfter.rewardPaidOut.toString());
    const rewardVaultNow = await tokenBalance(rewardVaultPda(pool));
    const surplusNow = rewardVaultNow > committed ? rewardVaultNow - committed : 0n;

    try {
      await program.methods
        .withdrawOfficialSurplus(new BN(poolId), new BN((surplusNow + 1n).toString()))
        .accounts({
          admin: admin.publicKey,
          config: configPda,
          pool,
          syrupMint,
          rewardVault: rewardVaultPda(pool),
          stakeVault: stakeVaultPda(pool),
          adminSyrup,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
      assert.fail("admin must not withdraw more than surplus or pending rewards owed to stakers");
    } catch (err) {
      assert.ok(err);
    }

    try {
      await program.methods
        .withdrawOfficialSurplus(new BN(poolId), new BN(stakeVaultBefore.toString()))
        .accounts({
          admin: admin.publicKey,
          config: configPda,
          pool,
          syrupMint,
          rewardVault: stakeVaultPda(pool),
          stakeVault: stakeVaultPda(pool),
          adminSyrup,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
      assert.fail("admin must not pull user staked principal from the stake vault");
    } catch (err) {
      assert.ok(err);
    }
    assert.equal((await tokenBalance(stakeVaultPda(pool))).toString(), stakeVaultBefore.toString());
    assert.isTrue(
      (await tokenBalance(rewardVaultPda(pool))) >= reserved,
      "reward vault must still cover outstanding user rewards"
    );

    const beforeUnstake = await tokenBalance(userSyrup);
    await program.methods
      .unstake(new BN(poolId), new BN("18446744073709551615"))
      .accounts({
        user: userA.publicKey,
        pool,
        position: positionPda(pool, userA.publicKey),
        stakeMint: syrupMint,
        rewardMint: syrupMint,
        stakeVault: stakeVaultPda(pool),
        rewardVault: rewardVaultPda(pool),
        userStake: userSyrup,
        userReward: userSyrup,
        stakeTokenProgram: TOKEN_PROGRAM_ID,
        rewardTokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([userA])
      .rpc();
    assert.isTrue((await tokenBalance(userSyrup)) > beforeUnstake);
  });
});
