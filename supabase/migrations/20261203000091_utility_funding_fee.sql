/* ==========================================================================
   Utility wallet top-ups: Nyra's ₦70 per-payment fee is ADDED ON TOP
   (management decision, 3 Dec 2026).
   --------------------------------------------------------------------------
   The customer chooses what their wallet should receive (amount). The
   one-time account asks for amount + funding_fee (transfer). Nyra keeps its
   fee and settles `amount` into Kandy's float; utility_wallet_fund() credits
   what Nyra settled, so the wallet receives exactly `amount`.
   ========================================================================== */

alter table public.utility_config
  add column if not exists funding_fee integer not null default 70 check (funding_fee between 0 and 2000);

alter table public.utility_wallet_fundings
  add column if not exists fee_added integer not null default 0 check (fee_added >= 0),
  add column if not exists transfer  integer check (transfer is null or transfer > 0);

create or replace function public.utility_funding_json(r public.utility_wallet_fundings)
returns jsonb language sql stable set search_path = public as $$
  select case when r.id is null then null else jsonb_build_object(
    'reference', r.reference,
    'amount', r.amount,                                   -- what the wallet receives
    'feeAdded', r.fee_added,                              -- funding fee shown to the customer
    'transfer', coalesce(r.transfer, r.amount),           -- what the customer sends
    'status', case when r.status = 'pending' and r.expires_at < now() then 'expired' else r.status end,
    'account', case when r.account_number is null then null else
      jsonb_build_object('number', r.account_number, 'name', r.account_name, 'bank', r.bank_name) end,
    'credited', r.credited, 'fee', r.fee,
    'expiresAt', r.expires_at, 'paidAt', r.paid_at, 'createdAt', r.created_at) end;
$$;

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
  /* Abuse brake: each account number is created at Nyra. */
  select count(*) into v_open from public.utility_wallet_fundings
   where user_id = p_user_id and created_at > now() - interval '30 minutes';
  if v_open >= 3 then
    raise exception 'You have started several top-ups recently. Please use the account number you already have, or wait a few minutes.'
      using errcode = 'P0001';
  end if;

  insert into public.utility_wallet_fundings (user_id, reference, amount, fee_added, transfer)
  values (p_user_id, 'KTUF' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 18)),
          p_amount, v_cfg.funding_fee, p_amount + v_cfg.funding_fee)
  returning * into v_row;
  return jsonb_build_object('reference', v_row.reference, 'amount', v_row.amount,
                            'feeAdded', v_row.fee_added, 'transfer', v_row.transfer);
end;
$$;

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
    'fundingFee',   c.funding_fee,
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

revoke all on function public.utility_funding_json(public.utility_wallet_fundings) from public, anon, authenticated;
grant execute on function public.utility_funding_json(public.utility_wallet_fundings) to service_role;
