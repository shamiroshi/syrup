#![allow(legacy_derive_helpers)]

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

pub mod emissions;
pub mod error;
pub mod pricing;
pub mod state;
pub mod token_utils;

use emissions::{pending_rewards, recompute_rate, reward_debt_for, update_pool};
use error::SyrupError;
use pricing::syrup_raw_for_create_pool;
use state::*;
use token_utils::{burn_checked_tokens, transfer_checked_tokens, validate_mint_account};

declare_id!("14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE");

#[program]
pub mod syrup_pools {
    use super::*;

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        pool_creation_fee_lamports: u64,
        pool_creation_fee_syrup: u64,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.syrup_mint = Pubkey::default();
        config.treasury = ctx.accounts.treasury.key();
        config.pool_creation_fee_lamports = pool_creation_fee_lamports;
        config.pool_creation_fee_syrup = pool_creation_fee_syrup;
        config.paused = false;
        config.pool_count = 0;
        config.official_pool = Pubkey::default();
        config.syrup_usd_price_e8 = 0;
        config.syrup_price_updated_at = 0;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn update_config(
        ctx: Context<UpdateConfig>,
        syrup_mint: Option<Pubkey>,
        treasury: Option<Pubkey>,
        pool_creation_fee_lamports: Option<u64>,
        pool_creation_fee_syrup: Option<u64>,
        paused: Option<bool>,
        new_admin: Option<Pubkey>,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        if let Some(mint) = syrup_mint {
            require!(
                config.official_pool == Pubkey::default(),
                SyrupError::OfficialPoolExists
            );
            if config.syrup_mint != mint {
                config.syrup_usd_price_e8 = 0;
                config.syrup_price_updated_at = 0;
            }
            config.syrup_mint = mint;
        }
        if let Some(t) = treasury {
            config.treasury = t;
        }
        if let Some(fee) = pool_creation_fee_lamports {
            config.pool_creation_fee_lamports = fee;
        }
        if let Some(fee) = pool_creation_fee_syrup {
            config.pool_creation_fee_syrup = fee;
        }
        if let Some(p) = paused {
            config.paused = p;
        }
        if let Some(admin) = new_admin {
            config.admin = admin;
        }
        Ok(())
    }

    /// Platform admin sets the on-chain SYRUP/USD price used to size the $100 creation burn.
    /// This is not a live market oracle. Price is USD * 1e8 per 1 whole SYRUP.
    pub fn set_syrup_price(ctx: Context<UpdateConfig>, usd_price_e8: u64) -> Result<()> {
        require!(
            ctx.accounts.config.syrup_mint_configured(),
            SyrupError::SyrupMintNotConfigured
        );
        require!(usd_price_e8 > 0, SyrupError::InvalidAmount);
        let config = &mut ctx.accounts.config;
        config.syrup_usd_price_e8 = usd_price_e8;
        config.syrup_price_updated_at = Clock::get()?.unix_timestamp;
        emit!(SyrupPriceUpdated {
            usd_price_e8,
            updated_at: config.syrup_price_updated_at,
        });
        Ok(())
    }

    pub fn create_pool(
        ctx: Context<CreatePool>,
        pool_id: u64,
        reward_amount: u64,
        start_time: i64,
        duration_seconds: i64,
        auto_compound: bool,
        name: String,
    ) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.config.pool_count, SyrupError::Unauthorized);
        require!(!ctx.accounts.config.paused, SyrupError::Paused);
        require!(reward_amount > 0, SyrupError::InvalidAmount);
        require!(
            duration_seconds >= MIN_DURATION_SECONDS && duration_seconds <= MAX_DURATION_SECONDS,
            SyrupError::InvalidDuration
        );
        require!(name.len() <= MAX_NAME_LEN, SyrupError::NameTooLong);
        if auto_compound {
            require_keys_eq!(
                ctx.accounts.stake_mint.key(),
                ctx.accounts.reward_mint.key(),
                SyrupError::InvalidAutoCompound
            );
        }

        validate_mint_account(
            &ctx.accounts.stake_mint.to_account_info(),
            &ctx.accounts.stake_token_program.key(),
        )?;
        validate_mint_account(
            &ctx.accounts.reward_mint.to_account_info(),
            &ctx.accounts.reward_token_program.key(),
        )?;

        let now = Clock::get()?.unix_timestamp;
        let start = if start_time <= 0 { now } else { start_time };
        require!(start + 30 >= now, SyrupError::InvalidStartTime);
        let end = start
            .checked_add(duration_seconds)
            .ok_or(error!(SyrupError::MathOverflow))?;

        let fee_lamports = ctx.accounts.config.pool_creation_fee_lamports;
        if fee_lamports > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.creator.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                fee_lamports,
            )?;
        }

        require!(
            ctx.accounts.config.syrup_mint_configured(),
            SyrupError::SyrupMintNotConfigured
        );
        require_keys_eq!(
            ctx.accounts.syrup_mint.key(),
            ctx.accounts.config.syrup_mint,
            SyrupError::SyrupMintNotConfigured
        );
        require!(
            ctx.accounts.config.syrup_usd_price_e8 > 0,
            SyrupError::SyrupPriceMissing
        );
        validate_mint_account(
            &ctx.accounts.syrup_mint.to_account_info(),
            &ctx.accounts.syrup_token_program.key(),
        )?;
        require_keys_eq!(
            *ctx.accounts.syrup_mint.to_account_info().owner,
            ctx.accounts.syrup_token_program.key(),
            SyrupError::MintProgramMismatch
        );

        let burn_amount = syrup_raw_for_create_pool(
            ctx.accounts.config.syrup_usd_price_e8,
            ctx.accounts.syrup_mint.decimals,
        )?;
        require!(
            ctx.accounts.creator_syrup.amount >= burn_amount,
            SyrupError::InsufficientSyrupBurn
        );

        let supply_before = ctx.accounts.syrup_mint.supply;
        let balance_before = ctx.accounts.creator_syrup.amount;
        burn_checked_tokens(
            &ctx.accounts.syrup_token_program,
            &ctx.accounts.creator_syrup,
            &ctx.accounts.syrup_mint,
            ctx.accounts.creator.to_account_info(),
            burn_amount,
        )?;
        ctx.accounts.syrup_mint.reload()?;
        ctx.accounts.creator_syrup.reload()?;
        require!(
            ctx.accounts.syrup_mint.supply
                == supply_before
                    .checked_sub(burn_amount)
                    .ok_or(error!(SyrupError::MathOverflow))?,
            SyrupError::SyrupBurnFailed
        );
        require!(
            ctx.accounts.creator_syrup.amount
                == balance_before
                    .checked_sub(burn_amount)
                    .ok_or(error!(SyrupError::MathOverflow))?,
            SyrupError::SyrupBurnFailed
        );

        emit!(PoolCreationBurned {
            creator: ctx.accounts.creator.key(),
            amount: burn_amount,
            usd_price_e8: ctx.accounts.config.syrup_usd_price_e8,
        });

        transfer_checked_tokens(
            &ctx.accounts.reward_token_program,
            &ctx.accounts.creator_reward,
            &ctx.accounts.reward_mint,
            &ctx.accounts.reward_vault,
            ctx.accounts.creator.to_account_info(),
            reward_amount,
            None,
        )?;

        let config = &mut ctx.accounts.config;
        let pool_id = config.pool_count;
        config.pool_count = config
            .pool_count
            .checked_add(1)
            .ok_or(error!(SyrupError::MathOverflow))?;

        let mut name_bytes = [0u8; MAX_NAME_LEN];
        name_bytes[..name.len()].copy_from_slice(name.as_bytes());

        let pool = &mut ctx.accounts.pool;
        pool.pool_id = pool_id;
        pool.creator = ctx.accounts.creator.key();
        pool.stake_mint = ctx.accounts.stake_mint.key();
        pool.reward_mint = ctx.accounts.reward_mint.key();
        pool.stake_vault = ctx.accounts.stake_vault.key();
        pool.reward_vault = ctx.accounts.reward_vault.key();
        pool.stake_token_program = ctx.accounts.stake_token_program.key();
        pool.reward_token_program = ctx.accounts.reward_token_program.key();
        pool.auto_compound = auto_compound;
        pool.total_staked = 0;
        pool.acc_reward_per_share = 0;
        pool.reward_per_second = recompute_rate(reward_amount, duration_seconds)?;
        pool.reward_funded = reward_amount;
        pool.reward_emitted = 0;
        pool.reward_paid_out = 0;
        pool.start_time = start;
        pool.end_time = end;
        pool.last_update_time = start;
        pool.is_official = false;
        pool.bump = ctx.bumps.pool;
        pool.stake_vault_bump = ctx.bumps.stake_vault;
        pool.reward_vault_bump = ctx.bumps.reward_vault;
        pool.name = name_bytes;

        emit!(PoolCreated {
            pool: pool.key(),
            pool_id,
            creator: pool.creator,
            stake_mint: pool.stake_mint,
            reward_mint: pool.reward_mint,
            reward_amount,
            start_time: start,
            end_time: end,
            auto_compound,
        });
        Ok(())
    }

    pub fn fund_pool(ctx: Context<FundPool>, pool_id: u64, amount: u64, extend_seconds: i64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require!(!ctx.accounts.config.paused, SyrupError::Paused);
        require!(amount > 0 || extend_seconds > 0, SyrupError::InvalidAmount);
        require!(extend_seconds >= 0, SyrupError::InvalidDuration);
        if ctx.accounts.pool.is_official {
            require_keys_eq!(
                ctx.accounts.creator.key(),
                ctx.accounts.config.admin,
                SyrupError::Unauthorized
            );
        } else {
            require_keys_eq!(
                ctx.accounts.creator.key(),
                ctx.accounts.pool.creator,
                SyrupError::Unauthorized
            );
        }

        let now = Clock::get()?.unix_timestamp;
        {
            let pool = &mut ctx.accounts.pool;
            update_pool(pool, now)?;
        }

        if amount > 0 && ctx.accounts.pool.end_time <= now {
            require!(extend_seconds > 0, SyrupError::PoolEndedNeedExtend);
        }

        if amount > 0 {
            transfer_checked_tokens(
                &ctx.accounts.reward_token_program,
                &ctx.accounts.creator_reward,
                &ctx.accounts.reward_mint,
                &ctx.accounts.reward_vault,
                ctx.accounts.creator.to_account_info(),
                amount,
                None,
            )?;
            ctx.accounts.reward_vault.reload()?;
        }

        let pool = &mut ctx.accounts.pool;
        if amount > 0 {
            pool.reward_funded = pool
                .reward_funded
                .checked_add(amount)
                .ok_or(error!(SyrupError::MathOverflow))?;
        }

        if extend_seconds > 0 {
            let new_end = pool
                .end_time
                .max(now)
                .checked_add(extend_seconds)
                .ok_or(error!(SyrupError::MathOverflow))?;
            require!(
                new_end - pool.start_time <= MAX_DURATION_SECONDS,
                SyrupError::InvalidDuration
            );
            pool.end_time = new_end;
        }

        let reserved = pool.reserved_rewards()?;
        let available = ctx
            .accounts
            .reward_vault
            .amount
            .checked_sub(reserved)
            .ok_or(error!(SyrupError::InsufficientRewardVault))?;
        if pool.end_time > now {
            let time_left = pool.end_time - now.max(pool.start_time);
            require!(time_left > 0, SyrupError::InvalidDuration);
            pool.reward_per_second = recompute_rate(available, time_left)?;
        } else {
            pool.reward_per_second = 0;
        }

        emit!(PoolFunded {
            pool: pool.key(),
            amount,
            extend_seconds,
            reward_per_second: pool.reward_per_second,
            end_time: pool.end_time,
        });
        Ok(())
    }

    /// Anyone may add the pool reward token. This cannot extend duration or
    /// change other pool settings, and contributed tokens stay in the reward vault.
    pub fn contribute(ctx: Context<Contribute>, pool_id: u64, amount: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require!(!ctx.accounts.config.paused, SyrupError::Paused);
        require!(amount > 0, SyrupError::InvalidAmount);

        let now = Clock::get()?.unix_timestamp;
        {
            let pool = &mut ctx.accounts.pool;
            update_pool(pool, now)?;
        }

        require!(
            ctx.accounts.pool.end_time > now,
            SyrupError::PoolEndedNeedExtend
        );

        transfer_checked_tokens(
            &ctx.accounts.reward_token_program,
            &ctx.accounts.contributor_reward,
            &ctx.accounts.reward_mint,
            &ctx.accounts.reward_vault,
            ctx.accounts.contributor.to_account_info(),
            amount,
            None,
        )?;
        ctx.accounts.reward_vault.reload()?;

        let pool = &mut ctx.accounts.pool;
        pool.reward_funded = pool
            .reward_funded
            .checked_add(amount)
            .ok_or(error!(SyrupError::MathOverflow))?;

        let reserved = pool.reserved_rewards()?;
        let available = ctx
            .accounts
            .reward_vault
            .amount
            .checked_sub(reserved)
            .ok_or(error!(SyrupError::InsufficientRewardVault))?;
        let time_left = pool.end_time - now.max(pool.start_time);
        require!(time_left > 0, SyrupError::InvalidDuration);
        pool.reward_per_second = recompute_rate(available, time_left)?;

        emit!(PoolContributed {
            pool: pool.key(),
            contributor: ctx.accounts.contributor.key(),
            amount,
            reward_per_second: pool.reward_per_second,
            reward_funded: pool.reward_funded,
            end_time: pool.end_time,
        });
        Ok(())
    }

    pub fn update_pool_accounting(ctx: Context<UpdatePoolAccounting>, pool_id: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        let now = Clock::get()?.unix_timestamp;
        update_pool(&mut ctx.accounts.pool, now)?;
        Ok(())
    }

    pub fn stake(mut ctx: Context<Stake>, pool_id: u64, amount: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require!(!ctx.accounts.config.paused, SyrupError::Paused);
        require!(amount > 0, SyrupError::InvalidAmount);

        let now = Clock::get()?.unix_timestamp;
        require!(now < ctx.accounts.pool.end_time, SyrupError::PoolClosed);
        require!(now >= ctx.accounts.pool.start_time, SyrupError::PoolNotStarted);

        settle_position(&mut ctx)?;

        transfer_checked_tokens(
            &ctx.accounts.stake_token_program,
            &ctx.accounts.user_stake,
            &ctx.accounts.stake_mint,
            &ctx.accounts.stake_vault,
            ctx.accounts.user.to_account_info(),
            amount,
            None,
        )?;

        let pool = &mut ctx.accounts.pool;
        let position = &mut ctx.accounts.position;
        position.amount = position
            .amount
            .checked_add(amount)
            .ok_or(error!(SyrupError::MathOverflow))?;
        pool.total_staked = pool
            .total_staked
            .checked_add(amount)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.reward_debt = reward_debt_for(position.amount, pool.acc_reward_per_share)?;

        emit!(Staked {
            pool: pool.key(),
            user: ctx.accounts.user.key(),
            amount,
            total_staked: pool.total_staked,
        });
        Ok(())
    }

    pub fn unstake(mut ctx: Context<Unstake>, pool_id: u64, amount: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require!(amount > 0, SyrupError::InvalidAmount);

        settle_unstake(&mut ctx)?;

        let amount = if amount == u64::MAX {
            ctx.accounts.position.amount
        } else {
            amount
        };
        require!(amount > 0, SyrupError::InvalidAmount);
        require!(
            ctx.accounts.position.amount >= amount,
            SyrupError::InsufficientStake
        );

        ctx.accounts.stake_vault.reload()?;
        require!(
            ctx.accounts.stake_vault.amount >= amount,
            SyrupError::InsufficientStakeVault
        );

        let pool_key = ctx.accounts.pool.key();
        let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
        let bump = [ctx.accounts.pool.bump];
        let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
        transfer_checked_tokens(
            &ctx.accounts.stake_token_program,
            &ctx.accounts.stake_vault,
            &ctx.accounts.stake_mint,
            &ctx.accounts.user_stake,
            ctx.accounts.pool.to_account_info(),
            amount,
            Some(&[seeds]),
        )?;

        let pool = &mut ctx.accounts.pool;
        let position = &mut ctx.accounts.position;
        position.amount = position
            .amount
            .checked_sub(amount)
            .ok_or(error!(SyrupError::MathOverflow))?;
        pool.total_staked = pool
            .total_staked
            .checked_sub(amount)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.reward_debt = reward_debt_for(position.amount, pool.acc_reward_per_share)?;

        emit!(Unstaked {
            pool: pool_key,
            user: ctx.accounts.user.key(),
            amount,
            remaining: position.amount,
        });
        Ok(())
    }

    pub fn harvest(ctx: Context<Harvest>, pool_id: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        let now = Clock::get()?.unix_timestamp;
        update_pool(&mut ctx.accounts.pool, now)?;

        let pending = pending_rewards(
            ctx.accounts.position.amount,
            ctx.accounts.pool.acc_reward_per_share,
            ctx.accounts.position.reward_debt,
        )?;
        require!(pending > 0, SyrupError::NothingToHarvest);

        ctx.accounts.reward_vault.reload()?;
        require!(
            ctx.accounts.reward_vault.amount >= pending,
            SyrupError::InsufficientRewardVault
        );

        let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
        let bump = [ctx.accounts.pool.bump];
        let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
        transfer_checked_tokens(
            &ctx.accounts.reward_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.reward_mint,
            &ctx.accounts.user_reward,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;

        let pool = &mut ctx.accounts.pool;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        let position = &mut ctx.accounts.position;
        position.reward_debt = reward_debt_for(position.amount, pool.acc_reward_per_share)?;

        emit!(Harvested {
            pool: pool.key(),
            user: ctx.accounts.user.key(),
            amount: pending,
        });
        Ok(())
    }

    pub fn compound(ctx: Context<Compound>, pool_id: u64) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require_keys_eq!(
            ctx.accounts.pool.stake_mint,
            ctx.accounts.pool.reward_mint,
            SyrupError::CompoundNotAllowed
        );

        let now = Clock::get()?.unix_timestamp;
        update_pool(&mut ctx.accounts.pool, now)?;

        let pending = pending_rewards(
            ctx.accounts.position.amount,
            ctx.accounts.pool.acc_reward_per_share,
            ctx.accounts.position.reward_debt,
        )?;
        require!(pending > 0, SyrupError::NothingToHarvest);

        ctx.accounts.reward_vault.reload()?;
        require!(
            ctx.accounts.reward_vault.amount >= pending,
            SyrupError::InsufficientRewardVault
        );

        let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
        let bump = [ctx.accounts.pool.bump];
        let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
        transfer_checked_tokens(
            &ctx.accounts.stake_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.stake_mint,
            &ctx.accounts.stake_vault,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;

        let pool = &mut ctx.accounts.pool;
        let position = &mut ctx.accounts.position;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.amount = position
            .amount
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        pool.total_staked = pool
            .total_staked
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.reward_debt = reward_debt_for(position.amount, pool.acc_reward_per_share)?;

        emit!(Compounded {
            pool: pool.key(),
            user: ctx.accounts.user.key(),
            amount: pending,
            new_stake: position.amount,
        });
        Ok(())
    }

    pub fn create_official_pool(
        ctx: Context<CreateOfficialPool>,
        pool_id: u64,
        reward_amount: u64,
        start_time: i64,
        duration_seconds: i64,
        name: String,
    ) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.config.pool_count, SyrupError::Unauthorized);
        require!(!ctx.accounts.config.paused, SyrupError::Paused);
        require!(
            ctx.accounts.config.official_pool == Pubkey::default(),
            SyrupError::OfficialPoolExists
        );
        require!(
            ctx.accounts.config.syrup_mint_configured(),
            SyrupError::SyrupMintNotConfigured
        );
        require_keys_eq!(
            ctx.accounts.syrup_mint.key(),
            ctx.accounts.config.syrup_mint,
            SyrupError::OfficialMintMismatch
        );
        require!(
            duration_seconds >= MIN_DURATION_SECONDS && duration_seconds <= MAX_DURATION_SECONDS,
            SyrupError::InvalidDuration
        );
        require!(name.len() <= MAX_NAME_LEN, SyrupError::NameTooLong);

        validate_mint_account(
            &ctx.accounts.syrup_mint.to_account_info(),
            &ctx.accounts.token_program.key(),
        )?;

        let now = Clock::get()?.unix_timestamp;
        let start = if start_time <= 0 { now } else { start_time };
        require!(start + 30 >= now, SyrupError::InvalidStartTime);
        let end = start
            .checked_add(duration_seconds)
            .ok_or(error!(SyrupError::MathOverflow))?;

        if reward_amount > 0 {
            transfer_checked_tokens(
                &ctx.accounts.token_program,
                &ctx.accounts.admin_syrup,
                &ctx.accounts.syrup_mint,
                &ctx.accounts.reward_vault,
                ctx.accounts.admin.to_account_info(),
                reward_amount,
                None,
            )?;
        }

        let config = &mut ctx.accounts.config;
        let pool_id = config.pool_count;
        config.pool_count = config
            .pool_count
            .checked_add(1)
            .ok_or(error!(SyrupError::MathOverflow))?;
        config.official_pool = ctx.accounts.pool.key();

        let mut name_bytes = [0u8; MAX_NAME_LEN];
        name_bytes[..name.len()].copy_from_slice(name.as_bytes());

        let pool = &mut ctx.accounts.pool;
        pool.pool_id = pool_id;
        pool.creator = ctx.accounts.admin.key();
        pool.stake_mint = ctx.accounts.syrup_mint.key();
        pool.reward_mint = ctx.accounts.syrup_mint.key();
        pool.stake_vault = ctx.accounts.stake_vault.key();
        pool.reward_vault = ctx.accounts.reward_vault.key();
        pool.stake_token_program = ctx.accounts.token_program.key();
        pool.reward_token_program = ctx.accounts.token_program.key();
        pool.auto_compound = true;
        pool.total_staked = 0;
        pool.acc_reward_per_share = 0;
        pool.reward_per_second = if reward_amount == 0 {
            0
        } else {
            recompute_rate(reward_amount, duration_seconds)?
        };
        pool.reward_funded = reward_amount;
        pool.reward_emitted = 0;
        pool.reward_paid_out = 0;
        pool.start_time = start;
        pool.end_time = end;
        pool.last_update_time = start;
        pool.is_official = true;
        pool.bump = ctx.bumps.pool;
        pool.stake_vault_bump = ctx.bumps.stake_vault;
        pool.reward_vault_bump = ctx.bumps.reward_vault;
        pool.name = name_bytes;

        emit!(PoolCreated {
            pool: pool.key(),
            pool_id,
            creator: pool.creator,
            stake_mint: pool.stake_mint,
            reward_mint: pool.reward_mint,
            reward_amount,
            start_time: start,
            end_time: end,
            auto_compound: true,
        });
        Ok(())
    }

    pub fn withdraw_official_surplus(
        ctx: Context<WithdrawOfficialSurplus>,
        pool_id: u64,
        amount: u64,
    ) -> Result<()> {
        require_eq!(pool_id, ctx.accounts.pool.pool_id, SyrupError::Unauthorized);
        require!(ctx.accounts.pool.is_official, SyrupError::NotOfficialPool);
        require_keys_eq!(
            ctx.accounts.pool.key(),
            ctx.accounts.config.official_pool,
            SyrupError::NotOfficialPool
        );
        require!(amount > 0, SyrupError::InvalidAmount);

        let now = Clock::get()?.unix_timestamp;
        update_pool(&mut ctx.accounts.pool, now)?;
        ctx.accounts.reward_vault.reload()?;
        ctx.accounts.stake_vault.reload()?;

        require!(
            ctx.accounts.stake_vault.amount >= ctx.accounts.pool.total_staked,
            SyrupError::InsufficientStakeVault
        );

        let committed = ctx.accounts.pool.committed_rewards()?;
        let surplus = ctx
            .accounts
            .reward_vault
            .amount
            .checked_sub(committed)
            .ok_or(error!(SyrupError::InsufficientRewardVault))?;
        require!(surplus > 0, SyrupError::NoSurplus);

        let amount = if amount == u64::MAX { surplus } else { amount };
        require!(amount <= surplus, SyrupError::InsufficientSurplus);

        let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
        let bump = [ctx.accounts.pool.bump];
        let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
        transfer_checked_tokens(
            &ctx.accounts.token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.syrup_mint,
            &ctx.accounts.admin_syrup,
            ctx.accounts.pool.to_account_info(),
            amount,
            Some(&[seeds]),
        )?;

        ctx.accounts.reward_vault.reload()?;
        let pool = &mut ctx.accounts.pool;
        let reserved_after = pool.reserved_rewards()?;
        let available = ctx
            .accounts
            .reward_vault
            .amount
            .checked_sub(reserved_after)
            .ok_or(error!(SyrupError::InsufficientRewardVault))?;
        if pool.end_time > now {
            let time_left = pool.end_time - now.max(pool.start_time);
            pool.reward_per_second = if time_left > 0 {
                recompute_rate(available, time_left)?
            } else {
                0
            };
        } else {
            pool.reward_per_second = 0;
        }

        let remaining_surplus = ctx
            .accounts
            .reward_vault
            .amount
            .saturating_sub(pool.committed_rewards()?);
        emit!(OfficialSurplusWithdrawn {
            pool: pool.key(),
            admin: ctx.accounts.admin.key(),
            amount,
            remaining_surplus,
        });
        Ok(())
    }
}

fn settle_position(ctx: &mut Context<Stake>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    update_pool(&mut ctx.accounts.pool, now)?;

    if ctx.accounts.position.amount == 0 {
        ctx.accounts.position.pool = ctx.accounts.pool.key();
        ctx.accounts.position.owner = ctx.accounts.user.key();
        ctx.accounts.position.bump = ctx.bumps.position;
        ctx.accounts.position.reward_debt = 0;
        return Ok(());
    }

    let pending = pending_rewards(
        ctx.accounts.position.amount,
        ctx.accounts.pool.acc_reward_per_share,
        ctx.accounts.position.reward_debt,
    )?;
    if pending == 0 {
        return Ok(());
    }

    ctx.accounts.reward_vault.reload()?;
    require!(
        ctx.accounts.reward_vault.amount >= pending,
        SyrupError::InsufficientRewardVault
    );

    let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
    let bump = [ctx.accounts.pool.bump];
    let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
    if ctx.accounts.pool.auto_compound {
        transfer_checked_tokens(
            &ctx.accounts.stake_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.stake_mint,
            &ctx.accounts.stake_vault,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;
        let pool = &mut ctx.accounts.pool;
        let position = &mut ctx.accounts.position;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.amount = position
            .amount
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        pool.total_staked = pool
            .total_staked
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
    } else {
        transfer_checked_tokens(
            &ctx.accounts.reward_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.reward_mint,
            &ctx.accounts.user_reward,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;
        let pool = &mut ctx.accounts.pool;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
    }
    Ok(())
}

fn settle_unstake(ctx: &mut Context<Unstake>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    update_pool(&mut ctx.accounts.pool, now)?;

    let pending = pending_rewards(
        ctx.accounts.position.amount,
        ctx.accounts.pool.acc_reward_per_share,
        ctx.accounts.position.reward_debt,
    )?;
    if pending == 0 {
        return Ok(());
    }

    ctx.accounts.reward_vault.reload()?;
    require!(
        ctx.accounts.reward_vault.amount >= pending,
        SyrupError::InsufficientRewardVault
    );

    let pool_id_bytes = ctx.accounts.pool.pool_id.to_le_bytes();
    let bump = [ctx.accounts.pool.bump];
    let seeds: &[&[u8]] = &[POOL_SEED, &pool_id_bytes, &bump];
    if ctx.accounts.pool.auto_compound {
        transfer_checked_tokens(
            &ctx.accounts.stake_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.stake_mint,
            &ctx.accounts.stake_vault,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;
        let pool = &mut ctx.accounts.pool;
        let position = &mut ctx.accounts.position;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        position.amount = position
            .amount
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
        pool.total_staked = pool
            .total_staked
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
    } else {
        transfer_checked_tokens(
            &ctx.accounts.reward_token_program,
            &ctx.accounts.reward_vault,
            &ctx.accounts.reward_mint,
            &ctx.accounts.user_reward,
            ctx.accounts.pool.to_account_info(),
            pending,
            Some(&[seeds]),
        )?;
        let pool = &mut ctx.accounts.pool;
        pool.reward_paid_out = pool
            .reward_paid_out
            .checked_add(pending)
            .ok_or(error!(SyrupError::MathOverflow))?;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: treasury receives optional pool creation fees
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, GlobalConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SyrupError::Unauthorized
    )]
    pub config: Account<'info, GlobalConfig>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64, reward_amount: u64, start_time: i64, duration_seconds: i64, auto_compound: bool, name: String)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    /// CHECK: must match config.treasury
    #[account(mut, constraint = treasury.key() == config.treasury)]
    pub treasury: UncheckedAccount<'info>,
    #[account(
        init,
        payer = creator,
        space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        constraint = *stake_mint.to_account_info().owner == stake_token_program.key()
            @ SyrupError::MintProgramMismatch
    )]
    pub stake_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        constraint = *reward_mint.to_account_info().owner == reward_token_program.key()
            @ SyrupError::MintProgramMismatch
    )]
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = creator,
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = stake_mint,
        token::authority = pool,
        token::token_program = stake_token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = creator,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = creator_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = creator_reward.owner == creator.key() @ SyrupError::InvalidTokenAccount,
        constraint = *creator_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub creator_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    pub stake_token_program: Interface<'info, TokenInterface>,
    pub reward_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    #[account(
        mut,
        constraint = syrup_mint.key() == config.syrup_mint @ SyrupError::SyrupMintNotConfigured
    )]
    pub syrup_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        constraint = creator_syrup.mint == syrup_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = creator_syrup.owner == creator.key() @ SyrupError::InvalidTokenAccount,
        constraint = *creator_syrup.to_account_info().owner == syrup_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub creator_syrup: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        constraint = *syrup_mint.to_account_info().owner == syrup_token_program.key()
            @ SyrupError::MintProgramMismatch
    )]
    pub syrup_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct FundPool<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = reward_mint,
        has_one = reward_vault,
        has_one = reward_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program,
        constraint = reward_vault.key() == pool.reward_vault @ SyrupError::InvalidVault
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = creator_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = creator_reward.owner == creator.key() @ SyrupError::InvalidTokenAccount,
        constraint = *creator_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub creator_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub reward_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct Contribute<'info> {
    #[account(mut)]
    pub contributor: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = reward_mint,
        has_one = reward_vault,
        has_one = reward_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program,
        constraint = reward_vault.key() == pool.reward_vault @ SyrupError::InvalidVault
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = contributor_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = contributor_reward.owner == contributor.key() @ SyrupError::InvalidTokenAccount,
        constraint = *contributor_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub contributor_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub reward_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct UpdatePoolAccounting<'info> {
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump
    )]
    pub pool: Account<'info, Pool>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct Stake<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = stake_mint,
        has_one = reward_mint,
        has_one = stake_vault,
        has_one = reward_vault,
        has_one = stake_token_program,
        has_one = reward_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + UserPosition::INIT_SPACE,
        seeds = [POSITION_SEED, pool.key().as_ref(), user.key().as_ref()],
        bump
    )]
    pub position: Box<Account<'info, UserPosition>>,
    pub stake_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump = pool.stake_vault_bump,
        token::mint = stake_mint,
        token::authority = pool,
        token::token_program = stake_token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = user_stake.mint == stake_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = user_stake.owner == user.key() @ SyrupError::InvalidTokenAccount,
        constraint = *user_stake.to_account_info().owner == stake_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub user_stake: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = user_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = user_reward.owner == user.key() @ SyrupError::InvalidTokenAccount,
        constraint = *user_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub user_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.stake_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub stake_token_program: Interface<'info, TokenInterface>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub reward_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct Unstake<'info> {
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = stake_mint,
        has_one = reward_mint,
        has_one = stake_vault,
        has_one = reward_vault,
        has_one = stake_token_program,
        has_one = reward_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, pool.key().as_ref(), user.key().as_ref()],
        bump = position.bump,
        constraint = position.owner == user.key() @ SyrupError::Unauthorized,
        constraint = position.pool == pool.key() @ SyrupError::Unauthorized
    )]
    pub position: Box<Account<'info, UserPosition>>,
    pub stake_mint: Box<InterfaceAccount<'info, Mint>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump = pool.stake_vault_bump,
        token::mint = stake_mint,
        token::authority = pool,
        token::token_program = stake_token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = user_stake.mint == stake_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = user_stake.owner == user.key() @ SyrupError::InvalidTokenAccount,
        constraint = *user_stake.to_account_info().owner == stake_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub user_stake: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = user_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = user_reward.owner == user.key() @ SyrupError::InvalidTokenAccount,
        constraint = *user_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub user_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.stake_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub stake_token_program: Interface<'info, TokenInterface>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub reward_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct Harvest<'info> {
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = reward_mint,
        has_one = reward_vault,
        has_one = reward_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, pool.key().as_ref(), user.key().as_ref()],
        bump = position.bump,
        constraint = position.owner == user.key() @ SyrupError::Unauthorized,
        constraint = position.pool == pool.key() @ SyrupError::Unauthorized
    )]
    pub position: Box<Account<'info, UserPosition>>,
    pub reward_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = reward_mint,
        token::authority = pool,
        token::token_program = reward_token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = user_reward.mint == reward_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = user_reward.owner == user.key() @ SyrupError::InvalidTokenAccount,
        constraint = *user_reward.to_account_info().owner == reward_token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub user_reward: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub reward_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct Compound<'info> {
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        has_one = stake_mint,
        has_one = stake_vault,
        has_one = reward_vault,
        has_one = stake_token_program
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, pool.key().as_ref(), user.key().as_ref()],
        bump = position.bump,
        constraint = position.owner == user.key() @ SyrupError::Unauthorized,
        constraint = position.pool == pool.key() @ SyrupError::Unauthorized
    )]
    pub position: Box<Account<'info, UserPosition>>,
    pub stake_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump = pool.stake_vault_bump,
        token::mint = stake_mint,
        token::authority = pool,
        token::token_program = stake_token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = stake_mint,
        token::authority = pool,
        token::token_program = stake_token_program,
        constraint = reward_vault.mint == stake_mint.key() @ SyrupError::InvalidVault
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.stake_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub stake_token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64, reward_amount: u64, start_time: i64, duration_seconds: i64, name: String)]
pub struct CreateOfficialPool<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SyrupError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        init,
        payer = admin,
        space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        constraint = *syrup_mint.to_account_info().owner == token_program.key()
            @ SyrupError::MintProgramMismatch
    )]
    pub syrup_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = syrup_mint,
        token::authority = pool,
        token::token_program = token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = admin,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump,
        token::mint = syrup_mint,
        token::authority = pool,
        token::token_program = token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = admin_syrup.mint == syrup_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = admin_syrup.owner == admin.key() @ SyrupError::InvalidTokenAccount,
        constraint = *admin_syrup.to_account_info().owner == token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub admin_syrup: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(pool_id: u64)]
pub struct WithdrawOfficialSurplus<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ SyrupError::Unauthorized
    )]
    pub config: Box<Account<'info, GlobalConfig>>,
    #[account(
        mut,
        seeds = [POOL_SEED, &pool_id.to_le_bytes()],
        bump = pool.bump,
        constraint = pool.is_official @ SyrupError::NotOfficialPool,
        has_one = reward_vault,
        has_one = stake_vault
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(address = pool.reward_mint)]
    pub syrup_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED, pool.key().as_ref()],
        bump = pool.reward_vault_bump,
        token::mint = syrup_mint,
        token::authority = pool,
        token::token_program = token_program
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        seeds = [STAKE_VAULT_SEED, pool.key().as_ref()],
        bump = pool.stake_vault_bump,
        token::mint = syrup_mint,
        token::authority = pool,
        token::token_program = token_program
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        constraint = admin_syrup.mint == syrup_mint.key() @ SyrupError::InvalidTokenAccount,
        constraint = admin_syrup.owner == admin.key() @ SyrupError::InvalidTokenAccount,
        constraint = *admin_syrup.to_account_info().owner == token_program.key()
            @ SyrupError::InvalidTokenAccount
    )]
    pub admin_syrup: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = pool.reward_token_program @ SyrupError::InvalidTokenProgramAccount)]
    pub token_program: Interface<'info, TokenInterface>,
}

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub pool_id: u64,
    pub creator: Pubkey,
    pub stake_mint: Pubkey,
    pub reward_mint: Pubkey,
    pub reward_amount: u64,
    pub start_time: i64,
    pub end_time: i64,
    pub auto_compound: bool,
}

#[event]
pub struct PoolFunded {
    pub pool: Pubkey,
    pub amount: u64,
    pub extend_seconds: i64,
    pub reward_per_second: u64,
    pub end_time: i64,
}

#[event]
pub struct PoolContributed {
    pub pool: Pubkey,
    pub contributor: Pubkey,
    pub amount: u64,
    pub reward_per_second: u64,
    pub reward_funded: u64,
    pub end_time: i64,
}

#[event]
pub struct Staked {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub total_staked: u64,
}

#[event]
pub struct Unstaked {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub remaining: u64,
}

#[event]
pub struct Harvested {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Compounded {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount: u64,
    pub new_stake: u64,
}

#[event]
pub struct OfficialSurplusWithdrawn {
    pub pool: Pubkey,
    pub admin: Pubkey,
    pub amount: u64,
    pub remaining_surplus: u64,
}

#[event]
pub struct SyrupPriceUpdated {
    pub usd_price_e8: u64,
    pub updated_at: i64,
}

#[event]
pub struct PoolCreationBurned {
    pub creator: Pubkey,
    pub amount: u64,
    pub usd_price_e8: u64,
}
