/* ==========================================================================
   Owner requests, 14 Dec 2026
   --------------------------------------------------------------------------
   1. DATA PLAN PRICES. The customer price of every data / cable plan used to
      be the provider's own price (SME Plug's reseller cost), so Kandy's made
      nothing on a sale. The owner now sets a selling price per plan in
      Admin → Utilities → Plan prices, and can hide plans. The provider is
      still paid its own price: utility_transactions.provider_amount records
      it, so amount − provider_amount is Kandy's margin on each sale.

   2. OWNER WALLET TRANSFERS. A manual wallet correction no longer creates or
      destroys money: debiting a customer moves the money INTO the owner's own
      Kandy's wallet, and crediting a customer takes it FROM the owner's
      wallet. Both legs are written to the ledger in one transaction.
   ========================================================================== */

/* ---- 1. Plan prices ------------------------------------------------------ */

create table if not exists public.utility_plan_prices (
  service     text not null check (service in ('data', 'cable', 'internet')),
  provider    text not null check (length(provider) between 1 and 40),
  plan_code   text not null check (length(plan_code) between 1 and 120),
  sell_price  integer check (sell_price is null or sell_price between 1 and 1000000),
  enabled     boolean not null default true,
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (service, provider, plan_code)
);
alter table public.utility_plan_prices enable row level security;
revoke all on public.utility_plan_prices from anon, authenticated;

/* What the provider is paid for this purchase (its own plan price). NULL on
   purchases made before plan prices existed: there amount was the cost. */
alter table public.utility_transactions
  add column if not exists provider_amount integer
    check (provider_amount is null or provider_amount > 0);

/* Managers: the saved prices for one network. Provider costs come from the
   utilities-admin Edge Function, which can reach the provider. */
create or replace function public.admin_utility_plan_prices(p_service text, p_provider text)
returns table(plan_code text, sell_price integer, enabled boolean, updated_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query
  select p.plan_code, p.sell_price, p.enabled, p.updated_at
    from public.utility_plan_prices p
   where p.service = p_service and p.provider = p_provider;
end;
$$;

/* Managers: save many plans at once.
   p_rows = [{ "code": "172", "sell_price": 350 | null, "enabled": true }, …]
   A null sell_price means "sell at the provider's price". */
create or replace function public.admin_utility_plan_save(p_service text, p_provider text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
  v_row jsonb;
  v_n   integer := 0;
  v_price integer;
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_service not in ('data', 'cable', 'internet') then
    raise exception 'Unknown service.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 1000 then
    raise exception 'Send a list of at most 1000 plans.' using errcode = '22023';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    if coalesce(btrim(v_row ->> 'code'), '') = '' then continue; end if;
    v_price := nullif(v_row ->> 'sell_price', '')::integer;
    if v_price is not null and (v_price < 1 or v_price > 1000000) then
      raise exception 'Price for plan % must be between ₦1 and ₦1,000,000.', v_row ->> 'code'
        using errcode = '22023';
    end if;
    insert into public.utility_plan_prices (service, provider, plan_code, sell_price, enabled, updated_by, updated_at)
    values (p_service, p_provider, left(btrim(v_row ->> 'code'), 120), v_price,
            coalesce((v_row ->> 'enabled')::boolean, true), v_uid, now())
    on conflict (service, provider, plan_code) do update
      set sell_price = excluded.sell_price, enabled = excluded.enabled,
          updated_by = excluded.updated_by, updated_at = now();
    v_n := v_n + 1;
  end loop;

  perform public.log_admin_action('utility.plan_prices', 'utility_plan_prices', p_service || ':' || p_provider,
    'Updated ' || v_n || ' ' || p_service || ' plan price(s) for ' || p_provider,
    jsonb_build_object('count', v_n));
  return jsonb_build_object('status', 'saved', 'count', v_n);
end;
$$;

revoke all on function public.admin_utility_plan_prices(text, text)      from public, anon;
revoke all on function public.admin_utility_plan_save(text, text, jsonb) from public, anon;
grant execute on function public.admin_utility_plan_prices(text, text)      to authenticated;
grant execute on function public.admin_utility_plan_save(text, text, jsonb) to authenticated;

/* Overview gains the margin made on plan sales in the chosen range. */
create or replace function public.admin_utility_overview(
  p_from timestamptz default null,
  p_to   timestamptz default null
)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := coalesce(p_from, '-infinity'::timestamptz);
  v_to   timestamptz := coalesce(p_to,   'infinity'::timestamptz);
  v_out  jsonb;
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  select jsonb_build_object(
    'from', p_from,
    'to',   p_to,
    'delivered', count(*) filter (where status = 'delivered'),
    'sales', coalesce(sum(amount) filter (where status = 'delivered'), 0),
    'fees', coalesce(sum(fee) filter (where status = 'delivered'), 0),
    'commission', coalesce(sum(commission) filter (where status = 'delivered'), 0),
    'margin', coalesce(sum(amount - coalesce(provider_amount, amount)) filter (where status = 'delivered'), 0),
    'attention', count(*) filter (where status in ('pending','processing','failed','refund_failed','mismatch')),
    'refunded', count(*) filter (where status = 'refunded'),
    'refundedAmount', coalesce(sum(total) filter (where status = 'refunded'), 0),
    'byService', coalesce((select jsonb_object_agg(s.service, s.n) from (
        select service, count(*) as n from public.utility_transactions
         where status = 'delivered' and created_at >= v_from and created_at < v_to group by service) s), '{}'::jsonb),
    'walletsTotal', (select coalesce(sum(balance), 0) from public.utility_wallets),
    'walletsCount', (select count(*) from public.utility_wallets where balance > 0),
    'bankFunding', (select coalesce(sum(amount), 0) from public.utility_wallet_ledger
                     where reason = 'bank_funding' and created_at >= v_from and created_at < v_to),
    'kandyTransfers', (select coalesce(sum(amount), 0) from public.utility_wallet_ledger
                     where reason = 'kandy_transfer' and created_at >= v_from and created_at < v_to),
    'transferFees', (select coalesce(sum(fee), 0) from public.utility_wallet_ledger
                     where reason = 'kandy_transfer' and created_at >= v_from and created_at < v_to),
    'fundingMargin', (select coalesce(sum(margin), 0) from public.utility_wallet_fundings
                     where status = 'paid' and paid_at >= v_from and paid_at < v_to))
  into v_out
  from public.utility_transactions where created_at >= v_from and created_at < v_to;
  return v_out;
end;
$$;

/* ---- 2. Owner wallet transfers -------------------------------------------- */

/* p_delta > 0: credit the customer, taken from the owner's wallet.
   p_delta < 0: debit the customer, paid into the owner's wallet.
   Neither wallet may go below zero. */
create or replace function public.admin_wallet_transfer(p_user_id uuid, p_delta integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_owner  uuid := (select auth.uid());
  v_amount integer := abs(coalesce(p_delta, 0));
  v_from   uuid;
  v_to     uuid;
  v_from_bal integer;
  v_to_bal   integer;
  v_cust_bal integer;
  v_own_bal  integer;
  v_ref    text := 'transfer:' || replace(gen_random_uuid()::text, '-', '');
  v_reason text := left(btrim(coalesce(p_reason, '')), 300);
begin
  if not public.is_owner() then
    raise exception 'Only the owner may move money between wallets' using errcode = '42501';
  end if;
  if v_amount = 0 then raise exception 'Amount must be more than zero' using errcode = '22023'; end if;
  if v_reason = '' then raise exception 'A reason is required' using errcode = '22023'; end if;
  if p_user_id is null or p_user_id = v_owner then
    raise exception 'Choose a customer other than yourself' using errcode = '22023';
  end if;

  if p_delta > 0 then v_from := v_owner;   v_to := p_user_id;
  else                v_from := p_user_id; v_to := v_owner;
  end if;

  /* Both wallets must exist; lock them in a fixed order so two transfers
     can never deadlock each other. */
  insert into public.wallets (user_id) values (v_owner) on conflict (user_id) do nothing;
  perform 1 from public.wallets where user_id in (v_from, v_to) order by user_id for update;

  select balance into v_from_bal from public.wallets where user_id = v_from;
  select balance into v_to_bal   from public.wallets where user_id = v_to;
  if v_from_bal is null or v_to_bal is null then
    raise exception 'No wallet for that customer' using errcode = 'P0002';
  end if;
  if v_from_bal < v_amount then
    if v_from = v_owner then
      raise exception 'Your wallet has ₦% — not enough to credit ₦%.', v_from_bal, v_amount using errcode = '22023';
    else
      raise exception 'The customer''s wallet has ₦% — not enough to debit ₦%.', v_from_bal, v_amount using errcode = '22023';
    end if;
  end if;

  update public.wallets set balance = balance - v_amount, updated_at = now()
   where user_id = v_from returning balance into v_from_bal;
  update public.wallets set balance = balance + v_amount, updated_at = now()
   where user_id = v_to   returning balance into v_to_bal;

  insert into public.wallet_transactions (user_id, type, reason, amount, balance_after, reference, description)
  values
    (v_from, 'debit',  'adjustment', v_amount, v_from_bal, v_ref || ':out',
     case when v_from = v_owner then 'Credited a customer: ' else 'Debited by Kandy''s: ' end || v_reason),
    (v_to,   'credit', 'adjustment', v_amount, v_to_bal,   v_ref || ':in',
     case when v_to = v_owner then 'From a customer debit: ' else 'Credited by Kandy''s: ' end || v_reason);

  v_cust_bal := case when v_from = p_user_id then v_from_bal else v_to_bal end;
  v_own_bal  := case when v_from = v_owner   then v_from_bal else v_to_bal end;

  perform public.log_admin_action('wallet.transfer', 'wallets', p_user_id::text,
    case when p_delta > 0 then 'Credited customer ₦' || v_amount || ' from owner wallet'
         else 'Debited customer ₦' || v_amount || ' into owner wallet' end,
    jsonb_build_object('delta', p_delta, 'reason', v_reason, 'reference', v_ref,
                       'customer_balance', v_cust_bal, 'owner_balance', v_own_bal));

  return jsonb_build_object('status', 'moved', 'reference', v_ref,
                            'balance_after', v_cust_bal, 'owner_balance', v_own_bal);
end;
$$;

revoke all on function public.admin_wallet_transfer(uuid, integer, text) from public, anon;
grant execute on function public.admin_wallet_transfer(uuid, integer, text) to authenticated;
