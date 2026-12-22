use crate::error::SyrupError;
use crate::state::{Pool, ACC_PRECISION};
use anchor_lang::prelude::*;

pub fn update_pool(pool: &mut Pool, now: i64) -> Result<()> {
    if now <= pool.last_update_time {
        return Ok(());
    }

    if pool.total_staked == 0 {
        pool.last_update_time = now;
        return Ok(());
    }

    let from = pool.last_update_time.max(pool.start_time);
    let to = now.min(pool.end_time);
    if to > from {
        let elapsed = (to - from) as u128;
        let mut reward = elapsed
            .checked_mul(pool.reward_per_second as u128)
            .ok_or(error!(SyrupError::MathOverflow))?;

        let remaining_budget = (pool.reward_funded as u128)
            .saturating_sub(pool.reward_emitted as u128);
        if reward > remaining_budget {
            reward = remaining_budget;
        }

        if reward > 0 {
            let increment = reward
                .checked_mul(ACC_PRECISION)
                .ok_or(error!(SyrupError::MathOverflow))?
                .checked_div(pool.total_staked as u128)
                .ok_or(error!(SyrupError::MathOverflow))?;
            pool.acc_reward_per_share = pool
                .acc_reward_per_share
                .checked_add(increment)
                .ok_or(error!(SyrupError::MathOverflow))?;
            let reward_u64 = u64::try_from(reward).map_err(|_| error!(SyrupError::MathOverflow))?;
            pool.reward_emitted = pool
                .reward_emitted
                .checked_add(reward_u64)
                .ok_or(error!(SyrupError::MathOverflow))?;
        }
    }

    pool.last_update_time = now;
    Ok(())
}

pub fn pending_rewards(amount: u64, acc_reward_per_share: u128, reward_debt: u128) -> Result<u64> {
    let accrued = (amount as u128)
        .checked_mul(acc_reward_per_share)
        .ok_or(error!(SyrupError::MathOverflow))?
        .checked_div(ACC_PRECISION)
        .ok_or(error!(SyrupError::MathOverflow))?;
    let pending = accrued.saturating_sub(reward_debt);
    u64::try_from(pending).map_err(|_| error!(SyrupError::MathOverflow))
}

pub fn reward_debt_for(amount: u64, acc_reward_per_share: u128) -> Result<u128> {
    (amount as u128)
        .checked_mul(acc_reward_per_share)
        .ok_or(error!(SyrupError::MathOverflow))?
        .checked_div(ACC_PRECISION)
        .ok_or(error!(SyrupError::MathOverflow))
}

pub fn recompute_rate(available: u64, time_left: i64) -> Result<u64> {
    require!(time_left > 0, SyrupError::InvalidDuration);
    Ok(available / (time_left as u64))
}
