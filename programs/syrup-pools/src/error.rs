use anchor_lang::prelude::*;

#[error_code]
pub enum SyrupError {
    #[msg("The program is paused")]
    Paused,
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Auto-compound is only valid when stake mint equals reward mint")]
    InvalidAutoCompound,
    #[msg("Invalid pool duration")]
    InvalidDuration,
    #[msg("Invalid start time")]
    InvalidStartTime,
    #[msg("Unsupported token program")]
    UnsupportedTokenProgram,
    #[msg("Mint account is not owned by the provided token program")]
    MintProgramMismatch,
    #[msg("This mint uses a Token-2022 extension that Syrup does not support")]
    UnsupportedMintExtension,
    #[msg("Token account mint or owner mismatch")]
    InvalidTokenAccount,
    #[msg("Vault account mismatch")]
    InvalidVault,
    #[msg("Insufficient staked balance")]
    InsufficientStake,
    #[msg("Nothing to harvest")]
    NothingToHarvest,
    #[msg("Compound is only available when stake mint equals reward mint")]
    CompoundNotAllowed,
    #[msg("Pool name is too long")]
    NameTooLong,
    #[msg("This pool is closed for new deposits")]
    PoolClosed,
    #[msg("Community pool rewards cannot be withdrawn by the creator")]
    CommunityWithdrawForbidden,
    #[msg("Only the official Syrup pool allows surplus withdrawal")]
    NotOfficialPool,
    #[msg("Official Syrup pool already exists")]
    OfficialPoolExists,
    #[msg("Official pool stake and reward mints must both be the configured SYRUP mint")]
    OfficialMintMismatch,
    #[msg("Requested amount exceeds surplus rewards that are not owed to stakers")]
    InsufficientSurplus,
    #[msg("No surplus rewards available")]
    NoSurplus,
    #[msg("Reward vault does not hold enough tokens for this payout")]
    InsufficientRewardVault,
    #[msg("Stake vault does not hold enough tokens")]
    InsufficientStakeVault,
    #[msg("SYRUP mint is not configured")]
    SyrupMintNotConfigured,
    #[msg("Pool is not active yet")]
    PoolNotStarted,
    #[msg("Invalid token program account")]
    InvalidTokenProgramAccount,
    #[msg("This pool has ended. Extend the duration when adding more rewards")]
    PoolEndedNeedExtend,
    #[msg("SYRUP price is missing or zero")]
    SyrupPriceMissing,
    #[msg("Not enough SYRUP to burn the pool creation amount")]
    InsufficientSyrupBurn,
    #[msg("SYRUP burn did not destroy the required supply")]
    SyrupBurnFailed,
}
