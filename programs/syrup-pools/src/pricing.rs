use crate::error::SyrupError;
use anchor_lang::prelude::*;

/// USD * 1e8 scale. Example: $1.00 = 100_000_000.
pub const USD_PRICE_SCALE: u64 = 100_000_000;
/// Community pool creation burns this many whole US dollars of SYRUP.
pub const CREATE_POOL_USD: u64 = 100;

/// Raw SYRUP amount worth `$100` at the configured price, rounded up.
/// `usd_price_e8` is USD per 1 whole SYRUP token, scaled by 1e8.
pub fn syrup_raw_for_create_pool(usd_price_e8: u64, decimals: u8) -> Result<u64> {
    require!(usd_price_e8 > 0, SyrupError::SyrupPriceMissing);
    let token_scale = 10u128
        .checked_pow(u32::from(decimals))
        .ok_or(error!(SyrupError::MathOverflow))?;
    let numerator = u128::from(CREATE_POOL_USD)
        .checked_mul(u128::from(USD_PRICE_SCALE))
        .and_then(|value| value.checked_mul(token_scale))
        .ok_or(error!(SyrupError::MathOverflow))?;
    let denom = u128::from(usd_price_e8);
    let raw = numerator
        .checked_add(denom - 1)
        .ok_or(error!(SyrupError::MathOverflow))?
        / denom;
    require!(raw > 0, SyrupError::InvalidAmount);
    u64::try_from(raw).map_err(|_| error!(SyrupError::MathOverflow))
}
