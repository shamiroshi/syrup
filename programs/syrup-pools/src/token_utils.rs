use crate::error::SyrupError;
use anchor_lang::prelude::*;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_spl::token::spl_token;
use anchor_spl::token_2022::spl_token_2022;
use anchor_spl::token_interface::{
    self, BurnChecked, Mint, TokenAccount, TokenInterface, TransferChecked,
};
use spl_token_2022::extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions};

pub fn is_supported_token_program(program_id: &Pubkey) -> bool {
    *program_id == spl_token::ID || *program_id == spl_token_2022::ID
}

pub fn validate_mint_account(mint_ai: &AccountInfo, token_program: &Pubkey) -> Result<u8> {
    require!(
        is_supported_token_program(token_program),
        SyrupError::UnsupportedTokenProgram
    );
    require_keys_eq!(*mint_ai.owner, *token_program, SyrupError::MintProgramMismatch);

    let data = mint_ai.try_borrow_data()?;
    if *token_program == spl_token::ID {
        let mint = spl_token::state::Mint::unpack(&data).map_err(|_| error!(SyrupError::MintProgramMismatch))?;
        require!(mint.is_initialized, SyrupError::MintProgramMismatch);
        return Ok(mint.decimals);
    }

    let state = StateWithExtensions::<spl_token_2022::state::Mint>::unpack(&data)
        .map_err(|_| error!(SyrupError::MintProgramMismatch))?;
    let extensions = state
        .get_extension_types()
        .map_err(|_| error!(SyrupError::UnsupportedMintExtension))?;
    for ext in extensions {
        match ext {
            ExtensionType::MetadataPointer
            | ExtensionType::TokenMetadata
            | ExtensionType::GroupPointer
            | ExtensionType::GroupMemberPointer
            | ExtensionType::TokenGroup
            | ExtensionType::TokenGroupMember => {}
            _ => return err!(SyrupError::UnsupportedMintExtension),
        }
    }
    Ok(state.base.decimals)
}

pub fn transfer_checked_tokens<'info>(
    token_program: &Interface<'info, TokenInterface>,
    from: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    to: &InterfaceAccount<'info, TokenAccount>,
    authority: AccountInfo<'info>,
    amount: u64,
    signer_seeds: Option<&[&[&[u8]]]>,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let accounts = TransferChecked {
        from: from.to_account_info(),
        mint: mint.to_account_info(),
        to: to.to_account_info(),
        authority,
    };
    let ctx = match signer_seeds {
        Some(seeds) => CpiContext::new_with_signer(token_program.to_account_info(), accounts, seeds),
        None => CpiContext::new(token_program.to_account_info(), accounts),
    };
    token_interface::transfer_checked(ctx, amount, mint.decimals)
}

pub fn burn_checked_tokens<'info>(
    token_program: &Interface<'info, TokenInterface>,
    from: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    authority: AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return err!(SyrupError::InvalidAmount);
    }
    let accounts = BurnChecked {
        mint: mint.to_account_info(),
        from: from.to_account_info(),
        authority,
    };
    token_interface::burn_checked(
        CpiContext::new(token_program.to_account_info(), accounts),
        amount,
        mint.decimals,
    )
}
