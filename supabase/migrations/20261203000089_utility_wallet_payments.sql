/* ==========================================================================
   Kandy's Utility wallet — the only way to pay for utilities
   --------------------------------------------------------------------------
   Two wallets per customer:
     Kandy's wallet    (existing, public.wallets)          food; Paystack top-ups
     Utility wallet    (new, public.utility_wallets)       airtime, data, bills

   Money into the Utility wallet comes from:
     • a bank transfer into the customer's own Nyra account number
       (static collection account, created once on request)
         Nyra webhook → utility_wallet_fund()          idempotent per Nyra session
     • a move from Kandy's wallet
         transfer_to_utility_wallet()                  ₦50 fee taken from the amount

   Money out of the Utility wallet:
     utility_open() → utility_pay_from_wallet()         debit + paid, one transaction
     failed purchase → utility_wallet_refund()          credit back, exactly once

   Every balance change writes one row in utility_wallet_ledger with a unique
   reference, inside the same transaction that moves the balance, under a
   row lock on the wallet. Balances can never go negative (CHECK).
   ========================================================================== */

/* ---- Settings ------------------------------------------------------------ */

alter table public.utility_config
  add column if not exists transfer_fee integer not null default 50 check (transfer_fee between 0 and 1000),
  add column if not exists transfer_min integer not null default 100 check (transfer_min between 1 and 100000);

/* ---- Tables ----------------------------------------------------------------- */

create table if not exists public.utility_wallets (
  user_id         uuid primary key references public.profiles (id) on delete cascade,
  balance         integer not null default 0 check (balance >= 0),
  status          text    not null default 'active' check (status in ('active','frozen')),
  external_ref    text unique check (external_ref is null or external_ref ~ '^[A-Za-z0-9_-]{10,26}$'),
  account_number  text unique check (account_number is null or account_number ~ '^[0-9]{10}$'),
  account_name    text check (account_name is null or length(account_name) <= 120),
  bank_name       text check (bank_name is null or length(bank_name) <= 80),
  nyra_account_id text check (nyra_account_id is null or length(nyra_account_id) <= 80),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.utility_wallet_ledger (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  type          text not null check (type in ('credit','debit')),
  reason        text not null check (reason in ('bank_funding','kandy_transfer','purchase','refund','adjustment')),
  amount        integer not null check (amount > 0),         -- what moved in/out of THIS wallet
  fee           integer not null default 0 check (fee >= 0), -- kept by Kandy's (transfer fee) or Nyra (collection fee)
  balance_after integer not null check (balance_after >= 0),
  reference     text not null unique,
  description   text not null default '',
  detail        jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists utility_wallet_ledger_user_idx on public.utility_wallet_ledger (user_id, created_at desc);

alter table public.utility_wallets       enable row level security;
alter table public.utility_wallet_ledger enable row level security;
revoke all on public.utility_wallets, public.utility_wallet_ledger from anon, authenticated;

/* Kandy's wallet gets a new ledger reason for moves to the Utility wallet.
   kt_wallet_ledger_totals() reports unknown debit reasons under other_out. */
alter table public.wallet_transactions drop constraint if exists wallet_transactions_reason_check;
alter table public.wallet_transactions add constraint wallet_transactions_reason_check
  check (reason in ('funding', 'order_payment', 'refund', 'adjustment', 'reward', 'utility_transfer'));

alter table public.utility_events drop constraint if exists utility_events_source_check;
alter table public.utility_events add constraint utility_events_source_check
  check (source in ('paystack','provider','requery','admin','system','wallet'));

/* 'wallet' = the Utility wallet. 'paystack' stays valid for purchases made
   before this change. */
alter table public.utility_transactions drop constraint if exists utility_transactions_gateway_check;
alter table public.utility_transactions add constraint utility_transactions_gateway_check
  check (gateway in ('paystack','wallet'));

/* ---- Internal: move money in the Utility wallet (caller holds no lock) ---- */

create or replace function public.utility_wallet_move(
  p_user_id uuid, p_type text, p_reason text, p_amount integer, p_fee integer,
  p_reference text, p_description text, p_detail jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_w public.utility_wallets;
  v_after integer;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Invalid amount' using errcode = '22023';
  end if;
  /* Already applied (webhook retry, double click): report, change nothing. */
  if exists (select 1 from public.utility_wallet_ledger where reference = p_reference) then
    select * into v_w from public.utility_wallets where user_id = p_user_id;
    return jsonb_build_object('status', 'duplicate', 'balance', coalesce(v_w.balance, 0));
  end if;

  insert into public.utility_wallets (user_id) values (p_user_id) on conflict (user_id) do nothing;
  select * into v_w from public.utility_wallets where user_id = p_user_id for update;

  if p_type = 'debit' then
    if v_w.status <> 'active' then
      return jsonb_build_object('status', 'wallet_frozen', 'balance', v_w.balance);
    end if;
    if v_w.balance < p_amount then
      return jsonb_build_object('status', 'insufficient_funds', 'balance', v_w.balance, 'required', p_amount);
    end if;
    v_after := v_w.balance - p_amount;
  else
    v_after := v_w.balance + p_amount;
  end if;

  insert into public.utility_wallet_ledger (user_id, type, reason, amount, fee, balance_after, reference, description, detail)
  values (p_user_id, p_type, p_reason, p_amount, coalesce(p_fee, 0), v_after, p_reference,
          left(coalesce(p_description, ''), 200), coalesce(p_detail, '{}'::jsonb));
  update public.utility_wallets set balance = v_after, updated_at = now() where user_id = p_user_id;

  return jsonb_build_object('status', 'ok', 'balance', v_after);
end;
$$;

/* ---- Customer: what the Utility wallet page shows ------------------------ */

create or replace function public.my_utility_wallet()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'balance',      coalesce(w.balance, 0),
    'status',       coalesce(w.status, 'active'),
    'account',      case when w.account_number is null then null else jsonb_build_object(
                      'number', w.account_number, 'name', w.account_name, 'bank', w.bank_name) end,
    'kandyBalance', coalesce((select k.available_balance from public.wallets k where k.user_id = auth.uid()), 0),
    'transferFee',  c.transfer_fee,
    'transferMin',  c.transfer_min,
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

/* ---- Customer: move money from Kandy's wallet ---------------------------- */

create or replace function public.transfer_to_utility_wallet(p_amount integer, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := (select auth.uid());
  v_cfg   public.utility_config;
  v_k     public.wallets;
  v_ref   text;
  v_get   integer;
  v_res   jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if p_request_id is null then raise exception 'Missing request id' using errcode = '22023'; end if;
  select * into v_cfg from public.utility_config where id;
  if not coalesce(v_cfg.live, false) then
    raise exception 'Utilities are not live yet.' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount < v_cfg.transfer_min or p_amount > 500000 then
    raise exception 'Enter an amount between ₦% and ₦500,000.', v_cfg.transfer_min using errcode = 'P0001';
  end if;
  if p_amount <= v_cfg.transfer_fee then
    raise exception 'The amount must be more than the ₦% transfer fee.', v_cfg.transfer_fee using errcode = 'P0001';
  end if;

  v_ref := 'utw:' || p_request_id::text;
  /* Same request again (double tap, retry): nothing moves twice. */
  if exists (select 1 from public.wallet_transactions where reference = v_ref) then
    return jsonb_build_object('status', 'duplicate',
      'utilityBalance', (select balance from public.utility_wallets where user_id = v_uid),
      'kandyBalance', (select available_balance from public.wallets where user_id = v_uid));
  end if;

  select * into v_k from public.wallets where user_id = v_uid for update;
  if v_k.user_id is null or v_k.available_balance < p_amount then
    return jsonb_build_object('status', 'insufficient_funds', 'kandyBalance', coalesce(v_k.available_balance, 0));
  end if;
  if v_k.status <> 'active' then
    return jsonb_build_object('status', 'wallet_frozen');
  end if;

  v_get := p_amount - v_cfg.transfer_fee;

  insert into public.wallet_transactions (user_id, type, reason, amount, balance_after, reference, description)
  values (v_uid, 'debit', 'utility_transfer', p_amount, v_k.balance - p_amount, v_ref,
          'Moved to Utility wallet (₦' || v_cfg.transfer_fee || ' fee)');
  update public.wallets set balance = balance - p_amount, updated_at = now() where user_id = v_uid;

  v_res := public.utility_wallet_move(v_uid, 'credit', 'kandy_transfer', v_get, v_cfg.transfer_fee, v_ref,
             'From Kandy''s wallet', jsonb_build_object('sent', p_amount, 'fee', v_cfg.transfer_fee));

  return jsonb_build_object('status', 'ok', 'sent', p_amount, 'fee', v_cfg.transfer_fee, 'received', v_get,
                            'utilityBalance', (v_res->>'balance')::integer,
                            'kandyBalance', v_k.available_balance - p_amount);
end;
$$;

/* ---- Server: the customer's Nyra account number -------------------------- */

create or replace function public.utility_wallet_account(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_w public.utility_wallets;
begin
  insert into public.utility_wallets (user_id) values (p_user_id) on conflict (user_id) do nothing;
  /* A stable reference per customer, so asking Nyra twice can't make two accounts. */
  update public.utility_wallets
     set external_ref = 'KTUW' || upper(substr(replace(p_user_id::text, '-', ''), 1, 20))
   where user_id = p_user_id and external_ref is null;
  select * into v_w from public.utility_wallets where user_id = p_user_id;
  return jsonb_build_object('externalRef', v_w.external_ref, 'number', v_w.account_number,
                            'name', v_w.account_name, 'bank', v_w.bank_name);
end;
$$;

create or replace function public.utility_wallet_set_account(
  p_user_id uuid, p_number text, p_name text, p_bank text, p_nyra_id text
) returns jsonb language plpgsql security definer set search_path = public as $$
begin
  update public.utility_wallets
     set account_number = coalesce(account_number, p_number),
         account_name = coalesce(account_name, left(p_name, 120)),
         bank_name = coalesce(bank_name, left(p_bank, 80)),
         nyra_account_id = coalesce(nyra_account_id, left(p_nyra_id, 80)),
         updated_at = now()
   where user_id = p_user_id;
  return public.utility_wallet_account(p_user_id);
end;
$$;

/* ---- Server: a bank transfer arrived (Nyra webhook) ---------------------- */

create or replace function public.utility_wallet_fund(
  p_external_ref text, p_account_number text, p_session_id text,
  p_received integer, p_settled integer, p_fee integer, p_raw jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_w   public.utility_wallets;
  v_res jsonb;
begin
  if coalesce(btrim(p_session_id), '') = '' then
    raise exception 'Missing session id' using errcode = '22023';
  end if;
  select * into v_w from public.utility_wallets
   where (p_external_ref is not null and external_ref = p_external_ref)
      or (p_account_number is not null and account_number = p_account_number)
   limit 1;
  if v_w.user_id is null then
    return jsonb_build_object('status', 'unknown_account');
  end if;
  /* The customer gets what actually reached Kandy's Nyra float. */
  if coalesce(p_settled, 0) <= 0 then
    return jsonb_build_object('status', 'nothing_to_credit');
  end if;

  v_res := public.utility_wallet_move(v_w.user_id, 'credit', 'bank_funding', p_settled, coalesce(p_fee, 0),
             'nyra:' || btrim(p_session_id), 'Bank transfer',
             jsonb_build_object('received', p_received, 'fee', p_fee, 'sender', p_raw->>'sender_name',
                                'bank', p_raw->>'sender_bank'));
  if v_res->>'status' = 'ok' then
    perform public.notify_user(v_w.user_id, 'payment', 'Utility wallet funded',
      '₦' || p_settled || ' has been added to your Utility wallet.', null);
  end if;
  return v_res || jsonb_build_object('userId', v_w.user_id);
end;
$$;

/* ---- Server: pay for a purchase / refund it ------------------------------ */

create or replace function public.utility_pay_from_wallet(p_user_id uuid, p_reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row public.utility_transactions;
  v_res jsonb;
begin
  select * into v_row from public.utility_transactions
   where reference = p_reference and user_id = p_user_id for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;
  if v_row.status <> 'awaiting_payment' then
    return jsonb_build_object('status', v_row.status, 'deliver', false);
  end if;

  v_res := public.utility_wallet_move(p_user_id, 'debit', 'purchase', v_row.total, 0, 'pay:' || v_row.reference,
             initcap(v_row.service) || ' · ' || upper(v_row.provider) || ' · ' || v_row.biller_code,
             jsonb_build_object('reference', v_row.reference));

  if v_res->>'status' <> 'ok' then
    update public.utility_transactions
       set status = 'payment_failed', gateway = 'wallet', updated_at = now(),
           last_error = case when v_res->>'status' = 'wallet_frozen' then 'Wallet frozen' else 'Insufficient wallet balance' end
     where id = v_row.id;
    perform public.utility_log(v_row.id, 'wallet', 'payment_failed', 'payment_failed', v_res);
    return v_res || jsonb_build_object('deliver', false);
  end if;

  update public.utility_transactions
     set status = 'paid', gateway = 'wallet', paid_at = now(), updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, 'wallet', 'paid', 'paid',
    jsonb_build_object('amount', v_row.total, 'balance_after', (v_res->>'balance')::integer));

  return jsonb_build_object('status', 'paid', 'deliver', true, 'balance', (v_res->>'balance')::integer);
end;
$$;

create or replace function public.utility_wallet_refund(p_reference text, p_source text default 'system')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row public.utility_transactions;
  v_res jsonb;
begin
  select * into v_row from public.utility_transactions where reference = p_reference for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;
  if v_row.gateway <> 'wallet' then
    raise exception 'Not a wallet payment' using errcode = '22023';
  end if;
  if v_row.status = 'refunded' then
    return jsonb_build_object('status', 'refunded', 'changed', false);
  end if;
  /* Only a purchase that definitely failed after payment is refunded. */
  if v_row.status not in ('failed','refund_pending','refund_failed') or v_row.paid_at is null then
    perform public.utility_log(v_row.id, p_source, 'refund_refused', v_row.status, '{}'::jsonb);
    return jsonb_build_object('status', v_row.status, 'changed', false);
  end if;

  v_res := public.utility_wallet_move(v_row.user_id, 'credit', 'refund', v_row.total, 0, 'refund:' || v_row.reference,
             'Refund · ' || initcap(v_row.service) || ' · ' || upper(v_row.provider) || ' · ' || v_row.biller_code,
             jsonb_build_object('reference', v_row.reference));

  update public.utility_transactions
     set status = 'refunded', refunded_at = coalesce(refunded_at, now()), updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, p_source, 'refunded', 'refunded',
    jsonb_build_object('to', 'utility_wallet', 'amount', v_row.total));

  if v_res->>'status' = 'ok' then
    perform public.notify_user(v_row.user_id, 'payment', 'Refund completed',
      'Your ₦' || v_row.total || ' has been returned to your Utility wallet.', v_row.reference);
  end if;
  return jsonb_build_object('status', 'refunded', 'changed', v_res->>'status' = 'ok');
end;
$$;

/* ---- Reads ------------------------------------------------------------------ */

create or replace function public.my_utility_transaction(p_reference text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
      'id', t.reference, 'service', t.service, 'provider', t.provider,
      'account', t.biller_code, 'product', t.product_name, 'customerName', t.customer_name,
      'amount', t.amount, 'fee', t.fee, 'total', t.total,
      'status', public.utility_customer_status(t.status),
      'token', t.token, 'units', t.token_units, 'paidWith', t.gateway,
      'createdAt', t.created_at, 'deliveredAt', t.delivered_at)
    from public.utility_transactions t
   where t.reference = p_reference and t.user_id = auth.uid();
$$;

create or replace function public.utility_public_settings()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'live',        c.live,
    'provider',    c.provider,
    'transferFee', c.transfer_fee,
    'transferMin', c.transfer_min,
    'services', coalesce((select jsonb_object_agg(s.service, jsonb_build_object(
                  'enabled', s.enabled, 'fee', s.fee,
                  'min', s.min_amount, 'max', s.max_amount))
                from public.utility_settings s), '{}'::jsonb))
  from public.utility_config c;
$$;

/* Managers see how much customers hold in Utility wallets (what the Nyra
   float must cover) and the transfer fees earned. */
create or replace function public.admin_utility_overview(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 366)));
        v_out jsonb;
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  select jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 30), 366)),
    'delivered', count(*) filter (where status = 'delivered'),
    'sales', coalesce(sum(amount) filter (where status = 'delivered'), 0),
    'fees', coalesce(sum(fee) filter (where status = 'delivered'), 0),
    'commission', coalesce(sum(commission) filter (where status = 'delivered'), 0),
    'attention', count(*) filter (where status in ('pending','processing','failed','refund_failed','mismatch')),
    'refunded', count(*) filter (where status = 'refunded'),
    'refundedAmount', coalesce(sum(total) filter (where status = 'refunded'), 0),
    'byService', coalesce((select jsonb_object_agg(s.service, s.n) from (
        select service, count(*) as n from public.utility_transactions
         where status = 'delivered' and created_at >= v_since group by service) s), '{}'::jsonb),
    'walletsTotal', (select coalesce(sum(balance), 0) from public.utility_wallets),
    'walletsCount', (select count(*) from public.utility_wallets where balance > 0),
    'bankFunding', (select coalesce(sum(amount), 0) from public.utility_wallet_ledger
                     where reason = 'bank_funding' and created_at >= v_since),
    'kandyTransfers', (select coalesce(sum(amount), 0) from public.utility_wallet_ledger
                     where reason = 'kandy_transfer' and created_at >= v_since),
    'transferFees', (select coalesce(sum(fee), 0) from public.utility_wallet_ledger
                     where reason = 'kandy_transfer' and created_at >= v_since))
  into v_out
  from public.utility_transactions where created_at >= v_since;
  return v_out;
end;
$$;

/* ---- Grants ----------------------------------------------------------------- */

revoke all on function public.utility_wallet_move(uuid,text,text,integer,integer,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.utility_wallet_account(uuid)                       from public, anon, authenticated;
revoke all on function public.utility_wallet_set_account(uuid,text,text,text,text) from public, anon, authenticated;
revoke all on function public.utility_wallet_fund(text,text,text,integer,integer,integer,jsonb) from public, anon, authenticated;
revoke all on function public.utility_pay_from_wallet(uuid,text)                 from public, anon, authenticated;
revoke all on function public.utility_wallet_refund(text,text)                   from public, anon, authenticated;
grant execute on function public.utility_wallet_move(uuid,text,text,integer,integer,text,text,jsonb) to service_role;
grant execute on function public.utility_wallet_account(uuid)                       to service_role;
grant execute on function public.utility_wallet_set_account(uuid,text,text,text,text) to service_role;
grant execute on function public.utility_wallet_fund(text,text,text,integer,integer,integer,jsonb) to service_role;
grant execute on function public.utility_pay_from_wallet(uuid,text)                 to service_role;
grant execute on function public.utility_wallet_refund(text,text)                   to service_role;

revoke all on function public.my_utility_wallet()                         from public, anon;
revoke all on function public.transfer_to_utility_wallet(integer, uuid)   from public, anon;
grant execute on function public.my_utility_wallet()                       to authenticated;
grant execute on function public.transfer_to_utility_wallet(integer, uuid) to authenticated;
