use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const POOL_SEED: &[u8] = b"pool";
pub const STAKE_VAULT_SEED: &[u8] = b"stake_vault";
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";
pub const POSITION_SEED: &[u8] = b"position";

pub const ACC_PRECISION: u128 = 1_000_000_000_000;
pub const MAX_NAME_LEN: usize = 32;
pub const MIN_DURATION_SECONDS: i64 = 5;
pub const MAX_DURATION_SECONDS: i64 = 60 * 60 * 24 * 365 * 3;

#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub admin: Pubkey,
    pub syrup_mint: Pubkey,
    pub treasury: Pubkey,
    pub pool_creation_fee_lamports: u64,
    pub pool_creation_fee_syrup: u64,
    pub paused: bool,
    pub pool_count: u64,
    pub official_pool: Pubkey,
    /// Platform-set USD price of 1 whole SYRUP, scaled by 1e8. Zero means unset.
    pub syrup_usd_price_e8: u64,
    pub syrup_price_updated_at: i64,
    pub bump: u8,
}

impl GlobalConfig {
    pub fn syrup_mint_configured(&self) -> bool {
        self.syrup_mint != Pubkey::default()
    }
}

#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub pool_id: u64,
    pub creator: Pubkey,
    pub stake_mint: Pubkey,
    pub reward_mint: Pubkey,
    pub stake_vault: Pubkey,
    pub reward_vault: Pubkey,
    pub stake_token_program: Pubkey,
    pub reward_token_program: Pubkey,
    pub auto_compound: bool,
    pub total_staked: u64,
    pub acc_reward_per_share: u128,
    pub reward_per_second: u64,
    pub reward_funded: u64,
    pub reward_emitted: u64,
    pub reward_paid_out: u64,
    pub start_time: i64,
    pub end_time: i64,
    pub last_update_time: i64,
    pub is_official: bool,
    pub bump: u8,
    pub stake_vault_bump: u8,
    pub reward_vault_bump: u8,
    pub name: [u8; MAX_NAME_LEN],
}

impl Pool {
    /// Rewards already emitted to stakers but not yet paid out.
    pub fn reserved_rewards(&self) -> Result<u64> {
        self.reward_emitted
            .checked_sub(self.reward_paid_out)
            .ok_or(error!(crate::error::SyrupError::MathOverflow))
    }

    /// Funded rewards that are still committed to this pool, including amounts
    /// that have not been emitted yet. Unallocated surplus is anything above this.
    pub fn committed_rewards(&self) -> Result<u64> {
        self.reward_funded
            .checked_sub(self.reward_paid_out)
            .ok_or(error!(crate::error::SyrupError::MathOverflow))
    }
}

#[account]
#[derive(InitSpace)]
pub struct UserPosition {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub reward_debt: u128,
    pub bump: u8,
}
