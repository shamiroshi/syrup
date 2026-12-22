use solana_program_test::{ProgramTest, ProgramTestContext};
use solana_sdk::{
    clock::Clock,
    instruction::{AccountMeta, Instruction},
    program_pack::Pack,
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_instruction, system_program,
    transaction::Transaction,
};
use spl_token::{
    instruction::{initialize_account3, initialize_mint, mint_to},
    state::{Account as TokenAccount, Mint},
};
use spl_token_2022::{
    extension::{metadata_pointer, transfer_fee, ExtensionType, StateWithExtensions},
    instruction::{
        initialize_account3 as initialize_account3_2022, initialize_mint2, mint_to as mint_to_2022,
    },
    state::{Account as TokenAccount2022, Mint as Mint2022},
};
use std::path::PathBuf;

const PROGRAM_ID: Pubkey = solana_sdk::pubkey!("14YyhCGvcz4XXqMjW2Z4LjfwpBGuPp7uHKzKKTsa2LJE");
const TOKEN_PROGRAM: Pubkey = spl_token::id();
const TOKEN_2022_PROGRAM: Pubkey = spl_token_2022::id();

const INIT_CONFIG: [u8; 8] = [208, 127, 21, 1, 194, 190, 196, 70];
const UPDATE_CONFIG: [u8; 8] = [29, 158, 252, 191, 10, 83, 219, 99];
const CREATE_POOL: [u8; 8] = [233, 146, 209, 142, 207, 104, 64, 188];
const FUND_POOL: [u8; 8] = [36, 57, 233, 176, 181, 20, 87, 159];
const CONTRIBUTE: [u8; 8] = [82, 33, 68, 131, 32, 0, 205, 95];
const UPDATE_ACCOUNTING: [u8; 8] = [206, 75, 80, 97, 98, 100, 187, 198];
const STAKE: [u8; 8] = [206, 176, 202, 18, 200, 209, 179, 108];
const UNSTAKE: [u8; 8] = [90, 95, 107, 42, 205, 124, 50, 225];
const HARVEST: [u8; 8] = [228, 241, 31, 182, 53, 169, 59, 199];
const COMPOUND: [u8; 8] = [165, 208, 251, 78, 242, 160, 141, 47];
const CREATE_OFFICIAL: [u8; 8] = [35, 10, 0, 30, 42, 35, 134, 186];
const WITHDRAW_SURPLUS: [u8; 8] = [109, 89, 58, 200, 15, 168, 173, 30];
const SET_SYRUP_PRICE: [u8; 8] = [30, 198, 51, 34, 101, 117, 196, 98];
const CREATE_BURN_RAW: u64 = 100_000_000; // $100 at $1 and 6 decimals

struct Harness {
    ctx: ProgramTestContext,
}

impl Harness {
    async fn start() -> Self {
        let deploy = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../target/deploy");
        std::env::set_var("SBF_OUT_DIR", &deploy);
        let mut pt = ProgramTest::default();
        pt.add_program("syrup_pools", PROGRAM_ID, None);
        let ctx = pt.start_with_context().await;
        Self { ctx }
    }

    fn payer(&self) -> &Keypair {
        &self.ctx.payer
    }

    async fn send(&mut self, ixs: &[Instruction], extra: &[&Keypair]) -> Result<(), String> {
        let blockhash = self
            .ctx
            .banks_client
            .get_latest_blockhash()
            .await
            .map_err(|e| e.to_string())?;
        let mut signers: Vec<&Keypair> = vec![self.payer()];
        signers.extend_from_slice(extra);
        let tx = Transaction::new_signed_with_payer(ixs, Some(&self.payer().pubkey()), &signers, blockhash);
        self.ctx
            .banks_client
            .process_transaction(tx)
            .await
            .map_err(|e| format!("{e:?}"))
    }

    async fn send_ok(&mut self, ixs: &[Instruction], extra: &[&Keypair]) {
        if let Err(err) = self.send(ixs, extra).await {
            panic!("transaction failed: {err}");
        }
    }

    async fn send_err(&mut self, ixs: &[Instruction], extra: &[&Keypair], label: &str) {
        if self.send(ixs, extra).await.is_ok() {
            panic!("expected failure: {label}");
        }
    }

    async fn airdrop(&mut self, to: &Pubkey, lamports: u64) {
        let ix = system_instruction::transfer(&self.payer().pubkey(), to, lamports);
        self.send_ok(&[ix], &[]).await;
    }

    async fn warp(&mut self, seconds: i64) {
        let mut clock: Clock = self.ctx.banks_client.get_sysvar().await.unwrap();
        clock.unix_timestamp += seconds;
        clock.slot += seconds.max(1) as u64;
        self.ctx.set_sysvar(&clock);
    }

    async fn create_mint(&mut self, authority: &Pubkey) -> Keypair {
        let mint = Keypair::new();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let lamports = rent.minimum_balance(Mint::LEN);
        let ixs = [
            system_instruction::create_account(
                &self.payer().pubkey(),
                &mint.pubkey(),
                lamports,
                Mint::LEN as u64,
                &TOKEN_PROGRAM,
            ),
            initialize_mint(&TOKEN_PROGRAM, &mint.pubkey(), authority, None, 6).unwrap(),
        ];
        self.send_ok(&ixs, &[&mint]).await;
        mint
    }

    async fn create_mint_2022(&mut self, authority: &Pubkey, with_metadata_pointer: bool) -> Keypair {
        let mint = Keypair::new();
        let extensions = if with_metadata_pointer {
            vec![ExtensionType::MetadataPointer]
        } else {
            vec![]
        };
        let space = ExtensionType::try_calculate_account_len::<Mint2022>(&extensions).unwrap();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let lamports = rent.minimum_balance(space);
        let mut ixs = vec![system_instruction::create_account(
            &self.payer().pubkey(),
            &mint.pubkey(),
            lamports,
            space as u64,
            &TOKEN_2022_PROGRAM,
        )];
        if with_metadata_pointer {
            ixs.push(
                metadata_pointer::instruction::initialize(
                    &TOKEN_2022_PROGRAM,
                    &mint.pubkey(),
                    Some(authority.clone()),
                    Some(mint.pubkey()),
                )
                .unwrap(),
            );
        }
        ixs.push(initialize_mint2(&TOKEN_2022_PROGRAM, &mint.pubkey(), authority, None, 6).unwrap());
        self.send_ok(&ixs, &[&mint]).await;
        mint
    }

    async fn create_mint_2022_with_transfer_fee(&mut self, authority: &Pubkey) -> Keypair {
        let mint = Keypair::new();
        let extensions = vec![ExtensionType::TransferFeeConfig];
        let space = ExtensionType::try_calculate_account_len::<Mint2022>(&extensions).unwrap();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let lamports = rent.minimum_balance(space);
        let ixs = [
            system_instruction::create_account(
                &self.payer().pubkey(),
                &mint.pubkey(),
                lamports,
                space as u64,
                &TOKEN_2022_PROGRAM,
            ),
            transfer_fee::instruction::initialize_transfer_fee_config(
                &TOKEN_2022_PROGRAM,
                &mint.pubkey(),
                Some(authority),
                Some(authority),
                100,
                1_000_000,
            )
            .unwrap(),
            initialize_mint2(&TOKEN_2022_PROGRAM, &mint.pubkey(), authority, None, 6).unwrap(),
        ];
        self.send_ok(&ixs, &[&mint]).await;
        mint
    }

    async fn create_token_account(&mut self, mint: &Pubkey, owner: &Pubkey) -> Keypair {
        let account = Keypair::new();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let lamports = rent.minimum_balance(TokenAccount::LEN);
        let ixs = [
            system_instruction::create_account(
                &self.payer().pubkey(),
                &account.pubkey(),
                lamports,
                TokenAccount::LEN as u64,
                &TOKEN_PROGRAM,
            ),
            initialize_account3(&TOKEN_PROGRAM, &account.pubkey(), mint, owner).unwrap(),
        ];
        self.send_ok(&ixs, &[&account]).await;
        account
    }

    async fn create_token_account_2022(&mut self, mint: &Pubkey, owner: &Pubkey) -> Keypair {
        let account = Keypair::new();
        let rent = self.ctx.banks_client.get_rent().await.unwrap();
        let lamports = rent.minimum_balance(TokenAccount2022::LEN);
        let ixs = [
            system_instruction::create_account(
                &self.payer().pubkey(),
                &account.pubkey(),
                lamports,
                TokenAccount2022::LEN as u64,
                &TOKEN_2022_PROGRAM,
            ),
            initialize_account3_2022(&TOKEN_2022_PROGRAM, &account.pubkey(), mint, owner).unwrap(),
        ];
        self.send_ok(&ixs, &[&account]).await;
        account
    }

    async fn mint_to(&mut self, mint: &Pubkey, dest: &Pubkey, authority: &Keypair, amount: u64) {
        let ix = mint_to(&TOKEN_PROGRAM, mint, dest, &authority.pubkey(), &[], amount).unwrap();
        if authority.pubkey() == self.payer().pubkey() {
            self.send_ok(&[ix], &[]).await;
        } else {
            self.send_ok(&[ix], &[authority]).await;
        }
    }

    async fn mint_to_2022(&mut self, mint: &Pubkey, dest: &Pubkey, authority: &Keypair, amount: u64) {
        let ix = mint_to_2022(&TOKEN_2022_PROGRAM, mint, dest, &authority.pubkey(), &[], amount).unwrap();
        if authority.pubkey() == self.payer().pubkey() {
            self.send_ok(&[ix], &[]).await;
        } else {
            self.send_ok(&[ix], &[authority]).await;
        }
    }

    async fn mint_supply(&mut self, mint: &Pubkey) -> u64 {
        let acc = self
            .ctx
            .banks_client
            .get_account(*mint)
            .await
            .unwrap()
            .expect("mint missing");
        if acc.owner == TOKEN_2022_PROGRAM {
            StateWithExtensions::<Mint2022>::unpack(&acc.data).unwrap().base.supply
        } else {
            Mint::unpack(&acc.data).unwrap().supply
        }
    }

    async fn account_exists(&mut self, address: &Pubkey) -> bool {
        self.ctx
            .banks_client
            .get_account(*address)
            .await
            .unwrap()
            .is_some()
    }

    async fn token_balance(&mut self, account: &Pubkey) -> u64 {
        let acc = self
            .ctx
            .banks_client
            .get_account(*account)
            .await
            .unwrap()
            .expect("token account missing");
        if acc.owner == TOKEN_2022_PROGRAM {
            StateWithExtensions::<TokenAccount2022>::unpack(&acc.data)
                .unwrap()
                .base
                .amount
        } else {
            TokenAccount::unpack(&acc.data).unwrap().amount
        }
    }

    async fn account_data(&mut self, address: &Pubkey) -> Vec<u8> {
        self.ctx
            .banks_client
            .get_account(*address)
            .await
            .unwrap()
            .expect("account missing")
            .data
    }
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &PROGRAM_ID).0
}

fn config_pda() -> Pubkey {
    pda(&[b"config"])
}

fn pool_pda(pool_id: u64) -> Pubkey {
    pda(&[b"pool", &pool_id.to_le_bytes()])
}

fn stake_vault_pda(pool: &Pubkey) -> Pubkey {
    pda(&[b"stake_vault", pool.as_ref()])
}

fn reward_vault_pda(pool: &Pubkey) -> Pubkey {
    pda(&[b"reward_vault", pool.as_ref()])
}

fn position_pda(pool: &Pubkey, owner: &Pubkey) -> Pubkey {
    pda(&[b"position", pool.as_ref(), owner.as_ref()])
}

fn u64_le(n: u64) -> [u8; 8] {
    n.to_le_bytes()
}

fn i64_le(n: i64) -> [u8; 8] {
    n.to_le_bytes()
}

fn encode_string(value: &str) -> Vec<u8> {
    let mut out = (value.len() as u32).to_le_bytes().to_vec();
    out.extend_from_slice(value.as_bytes());
    out
}

fn ix(disc: [u8; 8], extra: &[u8], accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = disc.to_vec();
    data.extend_from_slice(extra);
    Instruction {
        program_id: PROGRAM_ID,
        accounts,
        data,
    }
}

fn pool_total_staked(data: &[u8]) -> u64 {
    // 8 disc + 8 pool_id + 7*32 keys + 1 bool
    let offset = 8 + 8 + 32 * 7 + 1;
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn pool_is_official(data: &[u8]) -> bool {
    // 7 u64/i64 fields sit between acc_reward_per_share and is_official.
    let offset = 8 + 8 + 32 * 7 + 1 + 8 + 16 + 8 * 7;
    data[offset] == 1
}

fn pool_emitted_paid(data: &[u8]) -> (u64, u64) {
    let emitted_off = 8 + 8 + 32 * 7 + 1 + 8 + 16 + 8 + 8;
    let paid_off = emitted_off + 8;
    (
        u64::from_le_bytes(data[emitted_off..emitted_off + 8].try_into().unwrap()),
        u64::from_le_bytes(data[paid_off..paid_off + 8].try_into().unwrap()),
    )
}

fn pool_reward_per_second(data: &[u8]) -> u64 {
    let offset = 8 + 8 + 32 * 7 + 1 + 8 + 16;
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn pool_reward_funded(data: &[u8]) -> u64 {
    let offset = 8 + 8 + 32 * 7 + 1 + 8 + 16 + 8;
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn pool_end_time(data: &[u8]) -> i64 {
    let offset = 8 + 8 + 32 * 7 + 1 + 8 + 16 + 8 * 5;
    i64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn position_amount(data: &[u8]) -> u64 {
    let offset = 8 + 32 + 32;
    u64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn update_syrup_mint_ix(admin: Pubkey, mint: Pubkey) -> Instruction {
    let mut update = Vec::new();
    update.push(1);
    update.extend_from_slice(mint.as_ref());
    update.extend_from_slice(&[0, 0, 0, 0, 0]);
    ix(
        UPDATE_CONFIG,
        &update,
        vec![
            AccountMeta::new_readonly(admin, true),
            AccountMeta::new(config_pda(), false),
        ],
    )
}

fn set_syrup_price_ix(admin: Pubkey, usd_price_e8: u64) -> Instruction {
    ix(
        SET_SYRUP_PRICE,
        &u64_le(usd_price_e8),
        vec![
            AccountMeta::new_readonly(admin, true),
            AccountMeta::new(config_pda(), false),
        ],
    )
}

fn create_pool_ix(
    creator: Pubkey,
    treasury: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    creator_reward: Pubkey,
    syrup_mint: Pubkey,
    creator_syrup: Pubkey,
    reward_amount: u64,
    duration: i64,
    auto_compound: bool,
    name: &str,
) -> Instruction {
    create_pool_ix_ex(
        creator,
        treasury,
        pool_id,
        stake_mint,
        reward_mint,
        creator_reward,
        syrup_mint,
        creator_syrup,
        reward_amount,
        duration,
        auto_compound,
        name,
        TOKEN_PROGRAM,
        TOKEN_PROGRAM,
        TOKEN_PROGRAM,
    )
}

fn create_pool_ix_ex(
    creator: Pubkey,
    treasury: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    creator_reward: Pubkey,
    syrup_mint: Pubkey,
    creator_syrup: Pubkey,
    reward_amount: u64,
    duration: i64,
    auto_compound: bool,
    name: &str,
    stake_program: Pubkey,
    reward_program: Pubkey,
    syrup_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(reward_amount));
    data.extend_from_slice(&i64_le(0));
    data.extend_from_slice(&i64_le(duration));
    data.push(auto_compound as u8);
    data.extend_from_slice(&encode_string(name));
    ix(
        CREATE_POOL,
        &data,
        vec![
            AccountMeta::new(creator, true),
            AccountMeta::new(config_pda(), false),
            AccountMeta::new(treasury, false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(stake_mint, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(stake_vault_pda(&pool), false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(creator_reward, false),
            AccountMeta::new_readonly(stake_program, false),
            AccountMeta::new_readonly(reward_program, false),
            AccountMeta::new_readonly(system_program::id(), false),
            AccountMeta::new(syrup_mint, false),
            AccountMeta::new(creator_syrup, false),
            AccountMeta::new_readonly(syrup_program, false),
        ],
    )
}

fn fund_ix(creator: Pubkey, pool_id: u64, reward_mint: Pubkey, creator_reward: Pubkey, amount: u64) -> Instruction {
    fund_ix_ex(creator, pool_id, reward_mint, creator_reward, amount, TOKEN_PROGRAM)
}

fn fund_extend_ix(
    creator: Pubkey,
    pool_id: u64,
    reward_mint: Pubkey,
    creator_reward: Pubkey,
    amount: u64,
    extend_seconds: i64,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    data.extend_from_slice(&i64_le(extend_seconds));
    ix(
        FUND_POOL,
        &data,
        vec![
            AccountMeta::new(creator, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(creator_reward, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM, false),
        ],
    )
}

fn contribute_ix(
    contributor: Pubkey,
    pool_id: u64,
    reward_mint: Pubkey,
    contributor_reward: Pubkey,
    amount: u64,
) -> Instruction {
    contribute_ix_ex(
        contributor,
        pool_id,
        reward_mint,
        contributor_reward,
        amount,
        TOKEN_PROGRAM,
    )
}

fn contribute_ix_ex(
    contributor: Pubkey,
    pool_id: u64,
    reward_mint: Pubkey,
    contributor_reward: Pubkey,
    amount: u64,
    reward_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    ix(
        CONTRIBUTE,
        &data,
        vec![
            AccountMeta::new(contributor, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(contributor_reward, false),
            AccountMeta::new_readonly(reward_program, false),
        ],
    )
}

fn fund_ix_ex(
    creator: Pubkey,
    pool_id: u64,
    reward_mint: Pubkey,
    creator_reward: Pubkey,
    amount: u64,
    reward_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    data.extend_from_slice(&i64_le(0));
    ix(
        FUND_POOL,
        &data,
        vec![
            AccountMeta::new(creator, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(creator_reward, false),
            AccountMeta::new_readonly(reward_program, false),
        ],
    )
}

fn stake_ix(
    user: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    user_stake: Pubkey,
    user_reward: Pubkey,
    amount: u64,
) -> Instruction {
    stake_ix_ex(
        user,
        pool_id,
        stake_mint,
        reward_mint,
        user_stake,
        user_reward,
        amount,
        TOKEN_PROGRAM,
        TOKEN_PROGRAM,
    )
}

fn stake_ix_ex(
    user: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    user_stake: Pubkey,
    user_reward: Pubkey,
    amount: u64,
    stake_program: Pubkey,
    reward_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    ix(
        STAKE,
        &data,
        vec![
            AccountMeta::new(user, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool, false),
            AccountMeta::new(position_pda(&pool, &user), false),
            AccountMeta::new_readonly(stake_mint, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(stake_vault_pda(&pool), false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(user_stake, false),
            AccountMeta::new(user_reward, false),
            AccountMeta::new_readonly(stake_program, false),
            AccountMeta::new_readonly(reward_program, false),
            AccountMeta::new_readonly(system_program::id(), false),
        ],
    )
}

fn unstake_ix(
    user: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    user_stake: Pubkey,
    user_reward: Pubkey,
    amount: u64,
    position_owner: Pubkey,
) -> Instruction {
    unstake_ix_ex(
        user,
        pool_id,
        stake_mint,
        reward_mint,
        user_stake,
        user_reward,
        amount,
        position_owner,
        TOKEN_PROGRAM,
        TOKEN_PROGRAM,
    )
}

fn unstake_ix_ex(
    user: Pubkey,
    pool_id: u64,
    stake_mint: Pubkey,
    reward_mint: Pubkey,
    user_stake: Pubkey,
    user_reward: Pubkey,
    amount: u64,
    position_owner: Pubkey,
    stake_program: Pubkey,
    reward_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    ix(
        UNSTAKE,
        &data,
        vec![
            AccountMeta::new_readonly(user, true),
            AccountMeta::new(pool, false),
            AccountMeta::new(position_pda(&pool, &position_owner), false),
            AccountMeta::new_readonly(stake_mint, false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(stake_vault_pda(&pool), false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(user_stake, false),
            AccountMeta::new(user_reward, false),
            AccountMeta::new_readonly(stake_program, false),
            AccountMeta::new_readonly(reward_program, false),
        ],
    )
}

fn harvest_ix(user: Pubkey, pool_id: u64, reward_mint: Pubkey, user_reward: Pubkey) -> Instruction {
    harvest_ix_ex(user, pool_id, reward_mint, user_reward, TOKEN_PROGRAM)
}

fn harvest_ix_ex(
    user: Pubkey,
    pool_id: u64,
    reward_mint: Pubkey,
    user_reward: Pubkey,
    reward_program: Pubkey,
) -> Instruction {
    let pool = pool_pda(pool_id);
    ix(
        HARVEST,
        &u64_le(pool_id),
        vec![
            AccountMeta::new_readonly(user, true),
            AccountMeta::new(pool, false),
            AccountMeta::new(position_pda(&pool, &user), false),
            AccountMeta::new_readonly(reward_mint, false),
            AccountMeta::new(reward_vault_pda(&pool), false),
            AccountMeta::new(user_reward, false),
            AccountMeta::new_readonly(reward_program, false),
        ],
    )
}

fn withdraw_ix(admin: Pubkey, pool_id: u64, mint: Pubkey, admin_ata: Pubkey, amount: u64, reward_vault: Pubkey) -> Instruction {
    let pool = pool_pda(pool_id);
    let mut data = Vec::new();
    data.extend_from_slice(&u64_le(pool_id));
    data.extend_from_slice(&u64_le(amount));
    ix(
        WITHDRAW_SURPLUS,
        &data,
        vec![
            AccountMeta::new_readonly(admin, true),
            AccountMeta::new_readonly(config_pda(), false),
            AccountMeta::new(pool, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(reward_vault, false),
            AccountMeta::new_readonly(stake_vault_pda(&pool), false),
            AccountMeta::new(admin_ata, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM, false),
        ],
    )
}

fn main() {
    std::thread::Builder::new()
        .name("program-test".into())
        .stack_size(32 * 1024 * 1024)
        .spawn(|| {
            tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .thread_stack_size(32 * 1024 * 1024)
                .build()
                .expect("tokio runtime")
                .block_on(run_tests());
        })
        .expect("spawn test thread")
        .join()
        .expect("test thread");
}

async fn run_tests() {
    let mut h = Harness::start().await;
    let admin = h.payer().insecure_clone();
    let creator = Keypair::new();
    let user_a = Keypair::new();
    let user_b = Keypair::new();
    let attacker = Keypair::new();
    h.airdrop(&creator.pubkey(), 5_000_000_000).await;
    h.airdrop(&user_a.pubkey(), 5_000_000_000).await;
    h.airdrop(&user_b.pubkey(), 5_000_000_000).await;
    h.airdrop(&attacker.pubkey(), 5_000_000_000).await;

    let mut init_data = Vec::new();
    init_data.extend_from_slice(&0u64.to_le_bytes());
    init_data.extend_from_slice(&0u64.to_le_bytes());
    h.send_ok(
        &[ix(
            INIT_CONFIG,
            &init_data,
            vec![
                AccountMeta::new(admin.pubkey(), true),
                AccountMeta::new(admin.pubkey(), false),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new_readonly(system_program::id(), false),
            ],
        )],
        &[],
    )
    .await;
    println!("PASS initializes config");

    let meme = h.create_mint(&creator.pubkey()).await;
    let reward = h.create_mint(&creator.pubkey()).await;
    let syrup = h.create_mint(&admin.pubkey()).await;

    let creator_reward = h.create_token_account(&reward.pubkey(), &creator.pubkey()).await;
    let creator_meme = h.create_token_account(&meme.pubkey(), &creator.pubkey()).await;
    h.mint_to(&reward.pubkey(), &creator_reward.pubkey(), &creator, 5_000_000_000).await;
    h.mint_to(&meme.pubkey(), &creator_meme.pubkey(), &creator, 5_000_000_000).await;

    let a_meme = h.create_token_account(&meme.pubkey(), &user_a.pubkey()).await;
    let a_reward = h.create_token_account(&reward.pubkey(), &user_a.pubkey()).await;
    let b_meme = h.create_token_account(&meme.pubkey(), &user_b.pubkey()).await;
    let b_reward = h.create_token_account(&reward.pubkey(), &user_b.pubkey()).await;
    let attacker_meme = h.create_token_account(&meme.pubkey(), &attacker.pubkey()).await;
    let attacker_reward = h.create_token_account(&reward.pubkey(), &attacker.pubkey()).await;
    h.mint_to(&meme.pubkey(), &a_meme.pubkey(), &creator, 2_000_000_000).await;
    h.mint_to(&meme.pubkey(), &b_meme.pubkey(), &creator, 2_000_000_000).await;
    h.mint_to(&meme.pubkey(), &attacker_meme.pubkey(), &creator, 10_000_000).await;

    let creator_syrup = h.create_token_account(&syrup.pubkey(), &creator.pubkey()).await;
    let pool0 = pool_pda(0);
    h.send_err(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            600_000_000,
            12,
            false,
            "MEME farm",
        )],
        &[&creator],
        "create pool fails without configured SYRUP mint and burn",
    )
    .await;
    assert!(!h.account_exists(&pool0).await, "failed create must not leave a pool");
    println!("PASS create pool fails without the SYRUP burn");

    h.send_ok(&[update_syrup_mint_ix(admin.pubkey(), syrup.pubkey())], &[])
        .await;
    h.send_err(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            600_000_000,
            12,
            false,
            "MEME farm",
        )],
        &[&creator],
        "create pool fails when SYRUP price is missing",
    )
    .await;
    assert!(!h.account_exists(&pool0).await);

    h.send_ok(&[set_syrup_price_ix(admin.pubkey(), 100_000_000)], &[])
        .await;
    h.mint_to(&syrup.pubkey(), &creator_syrup.pubkey(), &admin, CREATE_BURN_RAW - 1)
        .await;
    let supply_before_short = h.mint_supply(&syrup.pubkey()).await;
    h.send_err(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            600_000_000,
            12,
            false,
            "MEME farm",
        )],
        &[&creator],
        "create pool fails when burned SYRUP is worth less than $100",
    )
    .await;
    assert!(!h.account_exists(&pool0).await, "short burn must not leave a pool");
    assert_eq!(h.mint_supply(&syrup.pubkey()).await, supply_before_short);
    println!("PASS create pool fails if SYRUP burn is worth less than $100");

    h.mint_to(&syrup.pubkey(), &creator_syrup.pubkey(), &admin, 10_000_000_000)
        .await;
    let supply_before = h.mint_supply(&syrup.pubkey()).await;
    let creator_syrup_before = h.token_balance(&creator_syrup.pubkey()).await;
    h.send_ok(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            600_000_000,
            12,
            false,
            "MEME farm",
        )],
        &[&creator],
    )
    .await;
    assert_eq!(h.mint_supply(&syrup.pubkey()).await, supply_before - CREATE_BURN_RAW);
    assert_eq!(
        h.token_balance(&creator_syrup.pubkey()).await,
        creator_syrup_before - CREATE_BURN_RAW
    );
    assert!(!pool_is_official(&h.account_data(&pool0).await));
    assert_eq!(h.token_balance(&reward_vault_pda(&pool0)).await, 600_000_000);
    println!("PASS creates a community pool and burns SYRUP supply");

    h.send_ok(
        &[stake_ix(
            user_a.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            a_meme.pubkey(),
            a_reward.pubkey(),
            1_000_000_000,
        )],
        &[&user_a],
    )
    .await;
    assert_eq!(h.token_balance(&stake_vault_pda(&pool0)).await, 1_000_000_000);
    println!("PASS stakes");

    h.warp(4).await;
    h.send_ok(&[ix(UPDATE_ACCOUNTING, &u64_le(0), vec![AccountMeta::new(pool0, false)])], &[])
        .await;
    let before_harvest = h.token_balance(&a_reward.pubkey()).await;
    h.send_ok(&[harvest_ix(user_a.pubkey(), 0, reward.pubkey(), a_reward.pubkey())], &[&user_a])
        .await;
    assert!(h.token_balance(&a_reward.pubkey()).await > before_harvest);
    println!("PASS accrues and harvests");

    let before_unstake = h.token_balance(&a_meme.pubkey()).await;
    h.send_ok(
        &[unstake_ix(
            user_a.pubkey(),
            0,
            meme.pubkey(),
            reward.pubkey(),
            a_meme.pubkey(),
            a_reward.pubkey(),
            u64::MAX,
            user_a.pubkey(),
        )],
        &[&user_a],
    )
    .await;
    assert_eq!(h.token_balance(&a_meme.pubkey()).await - before_unstake, 1_000_000_000);
    println!("PASS unstakes");

    h.send_ok(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            1,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            800_000_000,
            16,
            false,
            "share pool",
        )],
        &[&creator],
    )
    .await;
    h.send_ok(
        &[stake_ix(
            user_a.pubkey(),
            1,
            meme.pubkey(),
            reward.pubkey(),
            a_meme.pubkey(),
            a_reward.pubkey(),
            1_000_000_000,
        )],
        &[&user_a],
    )
    .await;
    h.send_ok(
        &[stake_ix(
            user_b.pubkey(),
            1,
            meme.pubkey(),
            reward.pubkey(),
            b_meme.pubkey(),
            b_reward.pubkey(),
            1_000_000_000,
        )],
        &[&user_b],
    )
    .await;
    h.warp(4).await;
    let a_before = h.token_balance(&a_reward.pubkey()).await;
    let b_before = h.token_balance(&b_reward.pubkey()).await;
    h.send_ok(&[harvest_ix(user_a.pubkey(), 1, reward.pubkey(), a_reward.pubkey())], &[&user_a])
        .await;
    h.send_ok(&[harvest_ix(user_b.pubkey(), 1, reward.pubkey(), b_reward.pubkey())], &[&user_b])
        .await;
    let a_gain = h.token_balance(&a_reward.pubkey()).await - a_before;
    let b_gain = h.token_balance(&b_reward.pubkey()).await - b_before;
    assert!(a_gain > 0 && b_gain > 0);
    let ratio = a_gain as f64 / b_gain as f64;
    assert!(ratio > 0.4 && ratio < 2.5, "expected similar shares, got {ratio}");
    println!("PASS proportional second user");

    let pool1 = pool_pda(1);
    h.send_err(
        &[unstake_ix(
            attacker.pubkey(),
            1,
            meme.pubkey(),
            reward.pubkey(),
            attacker_meme.pubkey(),
            attacker_reward.pubkey(),
            1,
            user_a.pubkey(),
        )],
        &[&attacker],
        "attacker cannot unstake another user",
    )
    .await;
    let vault_before = h.token_balance(&stake_vault_pda(&pool1)).await;
    h.send_err(
        &[unstake_ix(
            attacker.pubkey(),
            1,
            meme.pubkey(),
            reward.pubkey(),
            attacker_meme.pubkey(),
            attacker_reward.pubkey(),
            vault_before,
            attacker.pubkey(),
        )],
        &[&attacker],
        "attacker cannot drain vault",
    )
    .await;
    assert_eq!(h.token_balance(&stake_vault_pda(&pool1)).await, vault_before);
    println!("PASS cannot unstake others or drain vault");

    let auto_creator = h.create_token_account(&meme.pubkey(), &creator.pubkey()).await;
    h.mint_to(&meme.pubkey(), &auto_creator.pubkey(), &creator, 2_000_000_000).await;
    h.send_ok(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            2,
            meme.pubkey(),
            meme.pubkey(),
            auto_creator.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            500_000_000,
            16,
            true,
            "auto meme",
        )],
        &[&creator],
    )
    .await;
    h.send_ok(
        &[stake_ix(
            user_a.pubkey(),
            2,
            meme.pubkey(),
            meme.pubkey(),
            a_meme.pubkey(),
            a_meme.pubkey(),
            500_000_000,
        )],
        &[&user_a],
    )
    .await;
    h.warp(4).await;
    h.send_ok(
        &[ix(
            COMPOUND,
            &u64_le(2),
            vec![
                AccountMeta::new_readonly(user_a.pubkey(), true),
                AccountMeta::new(pool_pda(2), false),
                AccountMeta::new(position_pda(&pool_pda(2), &user_a.pubkey()), false),
                AccountMeta::new_readonly(meme.pubkey(), false),
                AccountMeta::new(stake_vault_pda(&pool_pda(2)), false),
                AccountMeta::new(reward_vault_pda(&pool_pda(2)), false),
                AccountMeta::new_readonly(TOKEN_PROGRAM, false),
            ],
        )],
        &[&user_a],
    )
    .await;
    let compounded = position_amount(&h.account_data(&position_pda(&pool_pda(2), &user_a.pubkey())).await);
    assert!(compounded > 500_000_000, "compound should increase stake");
    println!("PASS compounds");

    let wallet_before_unstake = h.token_balance(&a_meme.pubkey()).await;
    h.warp(2).await;
    h.send_ok(
        &[unstake_ix(
            user_a.pubkey(),
            2,
            meme.pubkey(),
            meme.pubkey(),
            a_meme.pubkey(),
            a_meme.pubkey(),
            u64::MAX,
            user_a.pubkey(),
        )],
        &[&user_a],
    )
    .await;
    let wallet_after_unstake = h.token_balance(&a_meme.pubkey()).await;
    assert!(
        wallet_after_unstake > wallet_before_unstake + 500_000_000,
        "unstake after compound should return principal plus compounded rewards"
    );
    assert_eq!(
        position_amount(&h.account_data(&position_pda(&pool_pda(2), &user_a.pubkey())).await),
        0
    );
    println!("PASS compound then unstake returns principal plus rewards");

    let settle_user = Keypair::new();
    h.airdrop(&settle_user.pubkey(), 2_000_000_000).await;
    let settle_ata = h.create_token_account(&meme.pubkey(), &settle_user.pubkey()).await;
    h.mint_to(&meme.pubkey(), &settle_ata.pubkey(), &creator, 400_000_000)
        .await;
    h.send_ok(
        &[stake_ix(
            settle_user.pubkey(),
            2,
            meme.pubkey(),
            meme.pubkey(),
            settle_ata.pubkey(),
            settle_ata.pubkey(),
            400_000_000,
        )],
        &[&settle_user],
    )
    .await;
    h.warp(2).await;
    let settle_before = h.token_balance(&settle_ata.pubkey()).await;
    h.send_ok(
        &[unstake_ix(
            settle_user.pubkey(),
            2,
            meme.pubkey(),
            meme.pubkey(),
            settle_ata.pubkey(),
            settle_ata.pubkey(),
            u64::MAX,
            settle_user.pubkey(),
        )],
        &[&settle_user],
    )
    .await;
    assert!(
        h.token_balance(&settle_ata.pubkey()).await > settle_before + 400_000_000,
        "auto pool unstake should compound pending rewards without a separate compound call"
    );
    println!("PASS auto pool settles compounding on unstake without harvest");

    h.send_ok(
        &[fund_ix(
            creator.pubkey(),
            1,
            reward.pubkey(),
            creator_reward.pubkey(),
            50_000_000,
        )],
        &[&creator],
    )
    .await;
    let community_vault = h.token_balance(&reward_vault_pda(&pool1)).await;
    h.send_err(
        &[withdraw_ix(
            creator.pubkey(),
            1,
            reward.pubkey(),
            creator_reward.pubkey(),
            1,
            reward_vault_pda(&pool1),
        )],
        &[&creator],
        "community creator cannot withdraw funded rewards",
    )
    .await;
    assert_eq!(h.token_balance(&reward_vault_pda(&pool1)).await, community_vault);
    println!("PASS community creator can top up but cannot withdraw funded rewards");

    h.mint_to(&reward.pubkey(), &attacker_reward.pubkey(), &creator, 80_000_000)
        .await;
    let funded_before = pool_reward_funded(&h.account_data(&pool1).await);
    let rate_before = pool_reward_per_second(&h.account_data(&pool1).await);
    let end_before = pool_end_time(&h.account_data(&pool1).await);
    let vault_before_contrib = h.token_balance(&reward_vault_pda(&pool1)).await;
    h.send_ok(
        &[contribute_ix(
            attacker.pubkey(),
            1,
            reward.pubkey(),
            attacker_reward.pubkey(),
            80_000_000,
        )],
        &[&attacker],
    )
    .await;
    let pool1_after = h.account_data(&pool1).await;
    assert_eq!(pool_reward_funded(&pool1_after), funded_before + 80_000_000);
    assert!(
        pool_reward_per_second(&pool1_after) > rate_before,
        "live contribution should raise the remaining emission rate"
    );
    assert_eq!(pool_end_time(&pool1_after), end_before);
    assert_eq!(
        h.token_balance(&reward_vault_pda(&pool1)).await,
        vault_before_contrib + 80_000_000
    );
    println!("PASS non-creator can contribute and reward accounting increases");

    h.send_err(
        &[withdraw_ix(
            attacker.pubkey(),
            1,
            reward.pubkey(),
            attacker_reward.pubkey(),
            1,
            reward_vault_pda(&pool1),
        )],
        &[&attacker],
        "contributor cannot withdraw contributed rewards",
    )
    .await;
    h.send_err(
        &[withdraw_ix(
            creator.pubkey(),
            1,
            reward.pubkey(),
            creator_reward.pubkey(),
            1,
            reward_vault_pda(&pool1),
        )],
        &[&creator],
        "creator still cannot withdraw after a third-party contribution",
    )
    .await;
    assert_eq!(
        h.token_balance(&reward_vault_pda(&pool1)).await,
        vault_before_contrib + 80_000_000
    );
    println!("PASS contributor and creator cannot withdraw community rewards");

    h.send_err(
        &[fund_extend_ix(
            attacker.pubkey(),
            1,
            reward.pubkey(),
            attacker_reward.pubkey(),
            0,
            5,
        )],
        &[&attacker],
        "contributor cannot extend pool duration",
    )
    .await;
    assert_eq!(pool_end_time(&h.account_data(&pool1).await), end_before);
    println!("PASS contributor cannot extend duration");

    h.send_ok(
        &[create_pool_ix(
            creator.pubkey(),
            admin.pubkey(),
            3,
            meme.pubkey(),
            reward.pubkey(),
            creator_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            200_000_000,
            8,
            false,
            "empty then stake",
        )],
        &[&creator],
    )
    .await;
    let pool3 = pool_pda(3);
    let empty_funded = h.token_balance(&reward_vault_pda(&pool3)).await;
    h.warp(3).await;
    assert_eq!(h.token_balance(&reward_vault_pda(&pool3)).await, empty_funded);
    h.send_ok(
        &[stake_ix(
            user_b.pubkey(),
            3,
            meme.pubkey(),
            reward.pubkey(),
            b_meme.pubkey(),
            b_reward.pubkey(),
            100_000_000,
        )],
        &[&user_b],
    )
    .await;
    h.warp(8).await;
    let before = h.token_balance(&b_meme.pubkey()).await;
    h.send_ok(
        &[unstake_ix(
            user_b.pubkey(),
            3,
            meme.pubkey(),
            reward.pubkey(),
            b_meme.pubkey(),
            b_reward.pubkey(),
            100_000_000,
            user_b.pubkey(),
        )],
        &[&user_b],
    )
    .await;
    assert_eq!(h.token_balance(&b_meme.pubkey()).await - before, 100_000_000);
    println!("PASS empty pool does not lose funds and unstake works after end");

    let mut update = Vec::new();
    update.push(1);
    update.extend_from_slice(syrup.pubkey().as_ref());
    update.extend_from_slice(&[0, 0, 0, 0, 0]);
    h.send_ok(
        &[ix(
            UPDATE_CONFIG,
            &update,
            vec![
                AccountMeta::new_readonly(admin.pubkey(), true),
                AccountMeta::new(config_pda(), false),
            ],
        )],
        &[],
    )
    .await;

    let admin_syrup = h.create_token_account(&syrup.pubkey(), &admin.pubkey()).await;
    h.mint_to(&syrup.pubkey(), &admin_syrup.pubkey(), &admin, 10_000_000_000).await;
    let official_id = 4u64;
    let official = pool_pda(official_id);
    let supply_before_official = h.mint_supply(&syrup.pubkey()).await;
    let mut official_data = Vec::new();
    official_data.extend_from_slice(&u64_le(official_id));
    official_data.extend_from_slice(&u64_le(1_000_000_000));
    official_data.extend_from_slice(&i64_le(0));
    official_data.extend_from_slice(&i64_le(20));
    official_data.extend_from_slice(&encode_string("Syrup"));
    h.send_ok(
        &[ix(
            CREATE_OFFICIAL,
            &official_data,
            vec![
                AccountMeta::new(admin.pubkey(), true),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new(official, false),
                AccountMeta::new_readonly(syrup.pubkey(), false),
                AccountMeta::new(stake_vault_pda(&official), false),
                AccountMeta::new(reward_vault_pda(&official), false),
                AccountMeta::new(admin_syrup.pubkey(), false),
                AccountMeta::new_readonly(TOKEN_PROGRAM, false),
                AccountMeta::new_readonly(system_program::id(), false),
            ],
        )],
        &[],
    )
    .await;
    assert!(pool_is_official(&h.account_data(&official).await));
    assert_eq!(h.mint_supply(&syrup.pubkey()).await, supply_before_official);
    println!("PASS official pool create does not require a SYRUP burn");

    h.mint_to(&syrup.pubkey(), &admin_syrup.pubkey(), &admin, 100_000_000).await;
    h.send_ok(
        &[fund_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            100_000_000,
        )],
        &[],
    )
    .await;
    println!("PASS official admin can add SYRUP");

    let user_syrup = h.create_token_account(&syrup.pubkey(), &user_a.pubkey()).await;
    h.mint_to(&syrup.pubkey(), &user_syrup.pubkey(), &admin, 500_000_000).await;
    h.send_ok(
        &[stake_ix(
            user_a.pubkey(),
            official_id,
            syrup.pubkey(),
            syrup.pubkey(),
            user_syrup.pubkey(),
            user_syrup.pubkey(),
            200_000_000,
        )],
        &[&user_a],
    )
    .await;
    h.warp(3).await;
    h.send_ok(
        &[ix(
            UPDATE_ACCOUNTING,
            &u64_le(official_id),
            vec![AccountMeta::new(official, false)],
        )],
        &[],
    )
    .await;

    let stake_vault_before = h.token_balance(&stake_vault_pda(&official)).await;
    let reward_vault_before = h.token_balance(&reward_vault_pda(&official)).await;
    h.send_err(
        &[withdraw_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            10_000_000,
            reward_vault_pda(&official),
        )],
        &[],
        "admin cannot withdraw funded rewards that are still committed to stakers",
    )
    .await;
    assert_eq!(h.token_balance(&reward_vault_pda(&official)).await, reward_vault_before);

    let attacker_syrup = h.create_token_account(&syrup.pubkey(), &attacker.pubkey()).await;
    h.mint_to(&syrup.pubkey(), &attacker_syrup.pubkey(), &admin, 40_000_000).await;
    let official_funded_before = pool_reward_funded(&h.account_data(&official).await);
    let official_end_before = pool_end_time(&h.account_data(&official).await);
    h.send_ok(
        &[contribute_ix(
            attacker.pubkey(),
            official_id,
            syrup.pubkey(),
            attacker_syrup.pubkey(),
            40_000_000,
        )],
        &[&attacker],
    )
    .await;
    assert_eq!(
        pool_reward_funded(&h.account_data(&official).await),
        official_funded_before + 40_000_000
    );
    assert_eq!(pool_end_time(&h.account_data(&official).await), official_end_before);
    h.send_err(
        &[withdraw_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            40_000_000,
            reward_vault_pda(&official),
        )],
        &[],
        "admin cannot withdraw contributed rewards as surplus",
    )
    .await;
    h.send_err(
        &[withdraw_ix(
            attacker.pubkey(),
            official_id,
            syrup.pubkey(),
            attacker_syrup.pubkey(),
            1,
            reward_vault_pda(&official),
        )],
        &[&attacker],
        "official contributor cannot withdraw",
    )
    .await;
    println!("PASS official contributions stay committed and cannot be withdrawn");

    h.mint_to(&syrup.pubkey(), &admin_syrup.pubkey(), &admin, 10_000_000).await;
    let transfer_surplus = spl_token::instruction::transfer(
        &TOKEN_PROGRAM,
        &admin_syrup.pubkey(),
        &reward_vault_pda(&official),
        &admin.pubkey(),
        &[],
        10_000_000,
    )
    .unwrap();
    h.send_ok(&[transfer_surplus], &[]).await;
    let admin_before = h.token_balance(&admin_syrup.pubkey()).await;
    let reward_before_surplus = h.token_balance(&reward_vault_pda(&official)).await;
    h.send_ok(
        &[withdraw_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            10_000_000,
            reward_vault_pda(&official),
        )],
        &[],
    )
    .await;
    assert_eq!(h.token_balance(&stake_vault_pda(&official)).await, stake_vault_before);
    assert_eq!(h.token_balance(&admin_syrup.pubkey()).await - admin_before, 10_000_000);
    assert_eq!(
        reward_before_surplus - h.token_balance(&reward_vault_pda(&official)).await,
        10_000_000
    );
    println!("PASS official admin can remove surplus SYRUP");

    h.send_ok(
        &[ix(
            UPDATE_ACCOUNTING,
            &u64_le(official_id),
            vec![AccountMeta::new(official, false)],
        )],
        &[],
    )
    .await;
    let official_data_now = h.account_data(&official).await;
    let (emitted, paid) = pool_emitted_paid(&official_data_now);
    let reserved = emitted.saturating_sub(paid);
    let committed = pool_reward_funded(&official_data_now).saturating_sub(paid);
    let reward_now = h.token_balance(&reward_vault_pda(&official)).await;
    let surplus_now = reward_now.saturating_sub(committed);
    h.send_err(
        &[withdraw_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            surplus_now + 1,
            reward_vault_pda(&official),
        )],
        &[],
        "admin cannot withdraw more than surplus or pending rewards",
    )
    .await;
    h.send_err(
        &[withdraw_ix(
            admin.pubkey(),
            official_id,
            syrup.pubkey(),
            admin_syrup.pubkey(),
            stake_vault_before,
            stake_vault_pda(&official),
        )],
        &[],
        "admin cannot pull staked principal",
    )
    .await;
    assert_eq!(h.token_balance(&stake_vault_pda(&official)).await, stake_vault_before);
    assert!(h.token_balance(&reward_vault_pda(&official)).await >= reserved);
    assert!(h.token_balance(&reward_vault_pda(&official)).await >= committed);
    println!("PASS official admin cannot remove user staked principal");

    let before_user_unstake = h.token_balance(&user_syrup.pubkey()).await;
    h.send_ok(
        &[unstake_ix(
            user_a.pubkey(),
            official_id,
            syrup.pubkey(),
            syrup.pubkey(),
            user_syrup.pubkey(),
            user_syrup.pubkey(),
            u64::MAX,
            user_a.pubkey(),
        )],
        &[&user_a],
    )
    .await;
    assert!(h.token_balance(&user_syrup.pubkey()).await > before_user_unstake);
    assert_eq!(pool_total_staked(&h.account_data(&official).await), 0);
    println!("PASS user can still unstake");

    let t22_stake = h.create_mint_2022(&creator.pubkey(), true).await;
    let t22_reward = h.create_mint_2022(&creator.pubkey(), false).await;
    let creator_t22_stake = h.create_token_account_2022(&t22_stake.pubkey(), &creator.pubkey()).await;
    let creator_t22_reward = h.create_token_account_2022(&t22_reward.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&t22_stake.pubkey(), &creator_t22_stake.pubkey(), &creator, 2_000_000_000)
        .await;
    h.mint_to_2022(&t22_reward.pubkey(), &creator_t22_reward.pubkey(), &creator, 800_000_000)
        .await;
    let user_t22_stake = h.create_token_account_2022(&t22_stake.pubkey(), &user_a.pubkey()).await;
    let user_t22_reward = h.create_token_account_2022(&t22_reward.pubkey(), &user_a.pubkey()).await;
    h.mint_to_2022(&t22_stake.pubkey(), &user_t22_stake.pubkey(), &creator, 500_000_000)
        .await;

    let t22_pool_id = 5u64;
    h.send_ok(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            t22_pool_id,
            t22_stake.pubkey(),
            t22_reward.pubkey(),
            creator_t22_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            800_000_000,
            12,
            false,
            "token2022 pool",
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
            TOKEN_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    h.send_ok(
        &[stake_ix_ex(
            user_a.pubkey(),
            t22_pool_id,
            t22_stake.pubkey(),
            t22_reward.pubkey(),
            user_t22_stake.pubkey(),
            user_t22_reward.pubkey(),
            500_000_000,
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_a],
    )
    .await;
    h.warp(4).await;
    let t22_reward_before = h.token_balance(&user_t22_reward.pubkey()).await;
    h.send_ok(
        &[harvest_ix_ex(
            user_a.pubkey(),
            t22_pool_id,
            t22_reward.pubkey(),
            user_t22_reward.pubkey(),
            TOKEN_2022_PROGRAM,
        )],
        &[&user_a],
    )
    .await;
    assert!(h.token_balance(&user_t22_reward.pubkey()).await > t22_reward_before);
    let t22_stake_before = h.token_balance(&user_t22_stake.pubkey()).await;
    h.send_ok(
        &[unstake_ix_ex(
            user_a.pubkey(),
            t22_pool_id,
            t22_stake.pubkey(),
            t22_reward.pubkey(),
            user_t22_stake.pubkey(),
            user_t22_reward.pubkey(),
            u64::MAX,
            user_a.pubkey(),
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_a],
    )
    .await;
    assert_eq!(
        h.token_balance(&user_t22_stake.pubkey()).await - t22_stake_before,
        500_000_000
    );
    println!("PASS Token-2022 pool create, stake, harvest, and unstake");

    let t22_contributor = h.create_token_account_2022(&t22_reward.pubkey(), &user_b.pubkey()).await;
    h.mint_to_2022(&t22_reward.pubkey(), &t22_contributor.pubkey(), &creator, 30_000_000)
        .await;
    let t22_funded_before = pool_reward_funded(&h.account_data(&pool_pda(t22_pool_id)).await);
    let t22_end_before = pool_end_time(&h.account_data(&pool_pda(t22_pool_id)).await);
    h.send_ok(
        &[contribute_ix_ex(
            user_b.pubkey(),
            t22_pool_id,
            t22_reward.pubkey(),
            t22_contributor.pubkey(),
            30_000_000,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_b],
    )
    .await;
    assert_eq!(
        pool_reward_funded(&h.account_data(&pool_pda(t22_pool_id)).await),
        t22_funded_before + 30_000_000
    );
    assert_eq!(
        pool_end_time(&h.account_data(&pool_pda(t22_pool_id)).await),
        t22_end_before
    );
    println!("PASS Token-2022 non-creator contribution updates reward accounting");

    let mixed_reward = h.create_token_account_2022(&t22_reward.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&t22_reward.pubkey(), &mixed_reward.pubkey(), &creator, 400_000_000)
        .await;
    let mixed_pool_id = 6u64;
    h.send_ok(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            mixed_pool_id,
            meme.pubkey(),
            t22_reward.pubkey(),
            mixed_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            400_000_000,
            12,
            false,
            "mixed spl t22",
            TOKEN_PROGRAM,
            TOKEN_2022_PROGRAM,
            TOKEN_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    let mixed_user_reward = h.create_token_account_2022(&t22_reward.pubkey(), &user_b.pubkey()).await;
    h.send_ok(
        &[stake_ix_ex(
            user_b.pubkey(),
            mixed_pool_id,
            meme.pubkey(),
            t22_reward.pubkey(),
            b_meme.pubkey(),
            mixed_user_reward.pubkey(),
            200_000_000,
            TOKEN_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_b],
    )
    .await;
    h.warp(4).await;
    let mixed_before = h.token_balance(&mixed_user_reward.pubkey()).await;
    h.send_ok(
        &[harvest_ix_ex(
            user_b.pubkey(),
            mixed_pool_id,
            t22_reward.pubkey(),
            mixed_user_reward.pubkey(),
            TOKEN_2022_PROGRAM,
        )],
        &[&user_b],
    )
    .await;
    assert!(h.token_balance(&mixed_user_reward.pubkey()).await > mixed_before);
    println!("PASS mixed SPL stake and Token-2022 reward pool");

    let compound_mint = h.create_mint_2022(&creator.pubkey(), true).await;
    let creator_compound = h.create_token_account_2022(&compound_mint.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&compound_mint.pubkey(), &creator_compound.pubkey(), &creator, 1_000_000_000)
        .await;
    let compound_pool_id = 7u64;
    h.send_ok(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            compound_pool_id,
            compound_mint.pubkey(),
            compound_mint.pubkey(),
            creator_compound.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            200_000_000,
            12,
            true,
            "t22 compound",
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
            TOKEN_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    let user_compound = h.create_token_account_2022(&compound_mint.pubkey(), &user_a.pubkey()).await;
    h.mint_to_2022(&compound_mint.pubkey(), &user_compound.pubkey(), &creator, 300_000_000)
        .await;
    h.send_ok(
        &[stake_ix_ex(
            user_a.pubkey(),
            compound_pool_id,
            compound_mint.pubkey(),
            compound_mint.pubkey(),
            user_compound.pubkey(),
            user_compound.pubkey(),
            300_000_000,
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_a],
    )
    .await;
    h.warp(4).await;
    let compound_pool = pool_pda(compound_pool_id);
    let staked_before = pool_total_staked(&h.account_data(&compound_pool).await);
    h.send_ok(
        &[ix(
            COMPOUND,
            &u64_le(compound_pool_id),
            vec![
                AccountMeta::new_readonly(user_a.pubkey(), true),
                AccountMeta::new(compound_pool, false),
                AccountMeta::new(position_pda(&compound_pool, &user_a.pubkey()), false),
                AccountMeta::new_readonly(compound_mint.pubkey(), false),
                AccountMeta::new(stake_vault_pda(&compound_pool), false),
                AccountMeta::new(reward_vault_pda(&compound_pool), false),
                AccountMeta::new_readonly(TOKEN_2022_PROGRAM, false),
            ],
        )],
        &[&user_a],
    )
    .await;
    assert!(pool_total_staked(&h.account_data(&compound_pool).await) > staked_before);
    println!("PASS Token-2022 auto-compound");
    h.warp(3).await;
    let t22_before = h.token_balance(&user_compound.pubkey()).await;
    h.send_ok(
        &[unstake_ix_ex(
            user_a.pubkey(),
            compound_pool_id,
            compound_mint.pubkey(),
            compound_mint.pubkey(),
            user_compound.pubkey(),
            user_compound.pubkey(),
            u64::MAX,
            user_a.pubkey(),
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&user_a],
    )
    .await;
    assert!(
        h.token_balance(&user_compound.pubkey()).await > t22_before + 300_000_000,
        "Token-2022 unstake after compound should return more than the original stake"
    );
    println!("PASS Token-2022 compound then unstake");

    let fee_mint = h.create_mint_2022_with_transfer_fee(&creator.pubkey()).await;
    let fee_reward = h.create_token_account_2022(&t22_reward.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&t22_reward.pubkey(), &fee_reward.pubkey(), &creator, 200_000_000)
        .await;
    h.send_err(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            8,
            fee_mint.pubkey(),
            t22_reward.pubkey(),
            fee_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            200_000_000,
            12,
            false,
            "fee mint pool",
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
            TOKEN_PROGRAM,
        )],
        &[&creator],
        "transfer-fee Token-2022 mint is rejected",
    )
    .await;
    assert!(!h.account_exists(&pool_pda(8)).await);
    println!("PASS Token-2022 transfer-fee mint cannot create a pool");

    h.send_err(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            8,
            t22_stake.pubkey(),
            t22_reward.pubkey(),
            fee_reward.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            200_000_000,
            12,
            false,
            "wrong program",
            TOKEN_PROGRAM,
            TOKEN_2022_PROGRAM,
            TOKEN_PROGRAM,
        )],
        &[&creator],
        "Token-2022 mint with classic SPL program is rejected",
    )
    .await;
    println!("PASS mismatched token program is rejected");

    h.warp(20).await;
    h.mint_to(&reward.pubkey(), &attacker_reward.pubkey(), &creator, 5_000_000)
        .await;
    let ended_vault = h.token_balance(&reward_vault_pda(&pool1)).await;
    let ended_funded = pool_reward_funded(&h.account_data(&pool1).await);
    h.send_err(
        &[contribute_ix(
            attacker.pubkey(),
            1,
            reward.pubkey(),
            attacker_reward.pubkey(),
            5_000_000,
        )],
        &[&attacker],
        "contribution cannot restart an ended pool",
    )
    .await;
    assert_eq!(h.token_balance(&reward_vault_pda(&pool1)).await, ended_vault);
    assert_eq!(pool_reward_funded(&h.account_data(&pool1).await), ended_funded);
    println!("PASS ended pool rejects random contributions");

    token_2022_syrup_suite().await;
    println!("ALL PROGRAM TESTS PASSED");
}

async fn token_2022_syrup_suite() {
    let mut h = Harness::start().await;
    let admin = h.payer().insecure_clone();
    let creator = Keypair::new();
    h.airdrop(&creator.pubkey(), 5_000_000_000).await;

    let mut init_data = Vec::new();
    init_data.extend_from_slice(&0u64.to_le_bytes());
    init_data.extend_from_slice(&0u64.to_le_bytes());
    h.send_ok(
        &[ix(
            INIT_CONFIG,
            &init_data,
            vec![
                AccountMeta::new(admin.pubkey(), true),
                AccountMeta::new(admin.pubkey(), false),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new_readonly(system_program::id(), false),
            ],
        )],
        &[],
    )
    .await;

    let syrup = h.create_mint_2022(&admin.pubkey(), true).await;
    let meme = h.create_mint(&creator.pubkey()).await;
    h.send_ok(&[update_syrup_mint_ix(admin.pubkey(), syrup.pubkey())], &[])
        .await;
    h.send_ok(&[set_syrup_price_ix(admin.pubkey(), 100_000_000)], &[])
        .await;

    let creator_syrup = h.create_token_account_2022(&syrup.pubkey(), &creator.pubkey()).await;
    let creator_meme = h.create_token_account(&meme.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&syrup.pubkey(), &creator_syrup.pubkey(), &admin, 1_000_000_000)
        .await;
    h.mint_to(&meme.pubkey(), &creator_meme.pubkey(), &creator, 1_000_000_000)
        .await;

    let supply_before = h.mint_supply(&syrup.pubkey()).await;
    h.send_ok(
        &[create_pool_ix_ex(
            creator.pubkey(),
            admin.pubkey(),
            0,
            meme.pubkey(),
            meme.pubkey(),
            creator_meme.pubkey(),
            syrup.pubkey(),
            creator_syrup.pubkey(),
            200_000_000,
            12,
            true,
            "t22 syrup burn",
            TOKEN_PROGRAM,
            TOKEN_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    assert_eq!(h.mint_supply(&syrup.pubkey()).await, supply_before - CREATE_BURN_RAW);
    println!("PASS Token-2022 SYRUP burn on community create");

    let admin_syrup = h.create_token_account_2022(&syrup.pubkey(), &admin.pubkey()).await;
    h.mint_to_2022(&syrup.pubkey(), &admin_syrup.pubkey(), &admin, 2_000_000_000)
        .await;
    let official_id = 1u64;
    let official = pool_pda(official_id);
    let supply_before_official = h.mint_supply(&syrup.pubkey()).await;
    let mut official_data = Vec::new();
    official_data.extend_from_slice(&u64_le(official_id));
    official_data.extend_from_slice(&u64_le(1_000_000_000));
    official_data.extend_from_slice(&i64_le(0));
    official_data.extend_from_slice(&i64_le(20));
    official_data.extend_from_slice(&encode_string("Syrup"));
    h.send_ok(
        &[ix(
            CREATE_OFFICIAL,
            &official_data,
            vec![
                AccountMeta::new(admin.pubkey(), true),
                AccountMeta::new(config_pda(), false),
                AccountMeta::new(official, false),
                AccountMeta::new_readonly(syrup.pubkey(), false),
                AccountMeta::new(stake_vault_pda(&official), false),
                AccountMeta::new(reward_vault_pda(&official), false),
                AccountMeta::new(admin_syrup.pubkey(), false),
                AccountMeta::new_readonly(TOKEN_2022_PROGRAM, false),
                AccountMeta::new_readonly(system_program::id(), false),
            ],
        )],
        &[],
    )
    .await;
    assert!(pool_is_official(&h.account_data(&official).await));
    assert_eq!(h.mint_supply(&syrup.pubkey()).await, supply_before_official);

    let user_syrup = h.create_token_account_2022(&syrup.pubkey(), &creator.pubkey()).await;
    h.mint_to_2022(&syrup.pubkey(), &user_syrup.pubkey(), &admin, 300_000_000)
        .await;
    h.send_ok(
        &[stake_ix_ex(
            creator.pubkey(),
            official_id,
            syrup.pubkey(),
            syrup.pubkey(),
            user_syrup.pubkey(),
            user_syrup.pubkey(),
            200_000_000,
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    h.warp(3).await;
    let official_staked = position_amount(&h.account_data(&position_pda(&official, &creator.pubkey())).await);
    h.send_ok(
        &[ix(
            COMPOUND,
            &u64_le(official_id),
            vec![
                AccountMeta::new_readonly(creator.pubkey(), true),
                AccountMeta::new(official, false),
                AccountMeta::new(position_pda(&official, &creator.pubkey()), false),
                AccountMeta::new_readonly(syrup.pubkey(), false),
                AccountMeta::new(stake_vault_pda(&official), false),
                AccountMeta::new(reward_vault_pda(&official), false),
                AccountMeta::new_readonly(TOKEN_2022_PROGRAM, false),
            ],
        )],
        &[&creator],
    )
    .await;
    let official_compounded =
        position_amount(&h.account_data(&position_pda(&official, &creator.pubkey())).await);
    assert!(
        official_compounded > official_staked,
        "official pool compound should increase stake"
    );
    let official_wallet_before = h.token_balance(&user_syrup.pubkey()).await;
    h.send_ok(
        &[unstake_ix_ex(
            creator.pubkey(),
            official_id,
            syrup.pubkey(),
            syrup.pubkey(),
            user_syrup.pubkey(),
            user_syrup.pubkey(),
            u64::MAX,
            creator.pubkey(),
            TOKEN_2022_PROGRAM,
            TOKEN_2022_PROGRAM,
        )],
        &[&creator],
    )
    .await;
    assert!(
        h.token_balance(&user_syrup.pubkey()).await >= official_wallet_before + official_compounded,
        "official unstake should return the compounded stake"
    );
    println!("PASS Token-2022 official SYRUP pool compounds and unstakes");
}
