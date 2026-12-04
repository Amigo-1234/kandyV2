/* ==========================================================================
   Utility wallet top-ups through ONE-TIME account numbers (Nyra dynamic
   collection accounts), chosen by management on 3 Dec 2026.
   --------------------------------------------------------------------------
   Add money:
     utilities-wallet { action: "fund", amount }
       → utility_wallet_funding_open()        pending row + unique reference
       → Nyra POST single-use-virtual-accounts (amount, 30 min expiry)
       → utility_wallet_funding_set_account() account details for the screen
   Customer transfers → signed webhook managed_wallet.temporary_account_funded
       → utility_wallet_fund()                matches the reference, credits
                                               the wallet once, marks it paid
   The browser polls my_utility_funding() until it is paid or expired.
   ========================================================================== */

alter table public.utility_config
  add column if not exists funding_min integer not null default 300 check (funding_min between 100 and 100000),
  add column if not exists funding_max integer not null default 500000 check (funding_max between 1000 and 5000000);

create table if not exists public.utility_wallet_fundings (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  reference       text not null unique check (reference ~ '^KTUF[0-9A-F]{18}$'),
  amount          integer not null check (amount > 0),
  status          text not null default 'pending' check (status in ('pending','paid','expired','failed')),
  account_number  text check (account_number is null or account_number ~ '^[0-9]{10}$'),
  account_name    text check (account_name is null or length(account_name) <= 120),
  bank_name       text check (bank_name is null or length(bank_name) <= 80),
  nyra_account_id text check (nyra_account_id is null or length(nyra_account_id) <= 80),
  credited        integer check (credited is null or credited >= 0),
  fee             integer check (fee is null or fee >= 0),
  last_error      text check (last_error is null or length(last_error) <= 300),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '30 minutes',
  paid_at         timestamptz
);
create index if not exists utility_wallet_fundings_user_idx on public.utility_wallet_fundings (user_id, created_at desc);
create index if not exists utility_wallet_fundings_acct_idx on public.utility_wallet_fundings (account_number);

alter table public.utility_wallet_fundings enable row level security;
revoke all on public.utility_wallet_fundings from anon, authenticated;

/* ---- Server: start a top-up ----------------------------------------------- */

create or replace function public.utility_wallet_funding_open(p_user_id uuid, p_amount integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_cfg  public.utility_config;
  v_open integer;
  v_row  public.utility_wallet_fundings;
begin
  select * into v_cfg from public.utility_config where id;
  if not coalesce(v_cfg.live, false) then
    raise exception 'Utilities are not live yet.' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount < v_cfg.funding_min or p_amount > v_cfg.funding_max then
    raise exception 'Enter an amount between ₦% and ₦%.', v_cfg.funding_min, v_cfg.funding_max using errcode = 'P0001';
  end if;
  /* Abuse brake: each account number costs Kandy's a Nyra fee. */
  select count(*) into v_open from public.utility_wallet_fundings
   where user_id = p_user_id and created_at > now() - interval '30 minutes';
  if v_open >= 3 then
    raise exception 'You have started several top-ups recently. Please use the account number you already have, or wait a few minutes.'
      using errcode = 'P0001';
  end if;

  insert into public.utility_wallet_fundings (user_id, reference, amount)
  values (p_user_id, 'KTUF' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 18)), p_amount)
  returning * into v_row;
  return jsonb_build_object('reference', v_row.reference, 'amount', v_row.amount);
end;
$$;

create or replace function public.utility_wallet_funding_set_account(
  p_reference text, p_number text, p_name text, p_bank text, p_nyra_id text, p_expires_at timestamptz
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_row public.utility_wallet_fundings;
begin
  update public.utility_wallet_fundings
     set account_number = p_number, account_name = left(p_name, 120), bank_name = left(p_bank, 80),
         nyra_account_id = left(p_nyra_id, 80),
         expires_at = coalesce(least(p_expires_at, now() + interval '24 hours'), expires_at)
   where reference = p_reference and status = 'pending'
  returning * into v_row;
  return public.utility_funding_json(v_row);
end;
$$;

create or replace function public.utility_wallet_funding_fail(p_reference text, p_error text)
returns void language sql security definer set search_path = public as $$
  update public.utility_wallet_fundings set status = 'failed', last_error = left(p_error, 300)
   where reference = p_reference and status = 'pending';
$$;

create or replace function public.utility_funding_json(r public.utility_wallet_fundings)
returns jsonb language sql stable set search_path = public as $$
  select case when r.id is null then null else jsonb_build_object(
    'reference', r.reference, 'amount', r.amount,
    'status', case when r.status = 'pending' and r.expires_at < now() then 'expired' else r.status end,
    'account', case when r.account_number is null then null else
      jsonb_build_object('number', r.account_number, 'name', r.account_name, 'bank', r.bank_name) end,
    'credited', r.credited, 'fee', r.fee,
    'expiresAt', r.expires_at, 'paidAt', r.paid_at, 'createdAt', r.created_at) end;
$$;

/* ---- Customer: follow a top-up -------------------------------------------- */

create or replace function public.my_utility_funding(p_reference text)
returns jsonb language sql stable security definer set search_path = public as $$
  select public.utility_funding_json(f)
    from public.utility_wallet_fundings f
   where f.reference = p_reference and f.user_id = auth.uid();
$$;

/* ---- Webhook: money arrived ------------------------------------------------ */

create or replace function public.utility_wallet_fund(
  p_external_ref text, p_account_number text, p_session_id text,
  p_received integer, p_settled integer, p_fee integer, p_raw jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
  v_f    public.utility_wallet_fundings;
  v_res  jsonb;
begin
  if coalesce(btrim(p_session_id), '') = '' then
    raise exception 'Missing session id' using errcode = '22023';
  end if;

  /* One-time account: matched by our reference (or its account number). */
  select * into v_f from public.utility_wallet_fundings
   where (p_external_ref is not null and reference = p_external_ref)
      or (p_external_ref is null and p_account_number is not null and account_number = p_account_number)
   order by created_at desc limit 1
   for update;
  if v_f.id is not null then
    v_user := v_f.user_id;
  else
    /* Older reusable accounts (none in use today). */
    select user_id into v_user from public.utility_wallets
     where (p_external_ref is not null and external_ref = p_external_ref)
        or (p_account_number is not null and account_number = p_account_number)
     limit 1;
  end if;
  if v_user is null then
    return jsonb_build_object('status', 'unknown_account');
  end if;
  /* The customer gets what actually reached Kandy's Nyra float. */
  if coalesce(p_settled, 0) <= 0 then
    return jsonb_build_object('status', 'nothing_to_credit');
  end if;

  v_res := public.utility_wallet_move(v_user, 'credit', 'bank_funding', p_settled, coalesce(p_fee, 0),
             'nyra:' || btrim(p_session_id), 'Bank transfer',
             jsonb_build_object('received', p_received, 'fee', p_fee, 'funding', v_f.reference,
                                'sender', p_raw->>'sender_name', 'bank', p_raw->>'sender_bank'));

  if v_f.id is not null and v_res->>'status' in ('ok','duplicate') then
    update public.utility_wallet_fundings
       set status = 'paid', paid_at = coalesce(paid_at, now()),
           credited = coalesce(credited, 0) + case when v_res->>'status' = 'ok' then p_settled else 0 end,
           fee = coalesce(fee, 0) + case when v_res->>'status' = 'ok' then coalesce(p_fee, 0) else 0 end
     where id = v_f.id;
  end if;
  if v_res->>'status' = 'ok' then
    perform public.notify_user(v_user, 'payment', 'Utility wallet funded',
      '₦' || p_settled || ' has been added to your Utility wallet.', null);
  end if;
  return v_res || jsonb_build_object('userId', v_user);
end;
$$;

/* Wallet summary also tells the page the top-up limits. */
create or replace function public.my_utility_wallet()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'balance',      coalesce(w.balance, 0),
    'status',       coalesce(w.status, 'active'),
    'account',      null,
    'kandyBalance', coalesce((select k.available_balance from public.wallets k where k.user_id = auth.uid()), 0),
    'transferFee',  c.transfer_fee,
    'transferMin',  c.transfer_min,
    'fundingMin',   c.funding_min,
    'fundingMax',   c.funding_max,
    'live',         c.live,
    'recent',       coalesce((select jsonb_agg(jsonb_build_object(
                      'type', l.type, 'reason', l.reason, 'amount', l.amount, 'fee', l.fee,
                      'balanceAfter', l.balance_after, 'description', l.description, 'createdAt', l.created_at)
                      order by l.created_at desc)
                    from (select * from public.utility_wallet_ledger
                           where user_id = auth.uid() order by created_at desc limit 20) l), '[]'::jsonb))
  from public.utility_config c
  left join public.utility_wallets w on w.user_id = auth.uid()
  where auth.uid() is not null;
$$;

revoke all on function public.utility_wallet_funding_open(uuid, integer) from public, anon, authenticated;
revoke all on function public.utility_wallet_funding_set_account(text,text,text,text,text,timestamptz) from public, anon, authenticated;
revoke all on function public.utility_wallet_funding_fail(text, text) from public, anon, authenticated;
revoke all on function public.utility_funding_json(public.utility_wallet_fundings) from public, anon, authenticated;
grant execute on function public.utility_wallet_funding_open(uuid, integer) to service_role;
grant execute on function public.utility_wallet_funding_set_account(text,text,text,text,text,timestamptz) to service_role;
grant execute on function public.utility_wallet_funding_fail(text, text) to service_role;
grant execute on function public.utility_funding_json(public.utility_wallet_fundings) to service_role;

revoke all on function public.my_utility_funding(text) from public, anon;
grant execute on function public.my_utility_funding(text) to authenticated;
