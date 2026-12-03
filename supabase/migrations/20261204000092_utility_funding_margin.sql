/* ==========================================================================
   Utility wallet top-ups: ₦100 funding fee, Kandy's keeps the difference
   (management + Nyra, 3–4 Dec 2026).
   --------------------------------------------------------------------------
   Nyra charges ₦70 per one-time-account payment (₦50 bank, ₦20 Nyra).
   Kandy's charges the customer ₦100 on top of the amount they add:

     customer adds ₦1,000  → transfers ₦1,100
     Nyra keeps ₦70        → settles ₦1,030 into Kandy's float
     wallet credited       → exactly ₦1,000
     Kandy's earns         → ₦30 (stays in the float, not in any wallet)

   Rule (utility_wallet_fund, one-time accounts):
     credit = least(settled, received − fee_added)
   so the customer always pays the fee they were shown, any over/under
   transfer still credits fairly, and the wallet never gets more than
   actually reached the float. margin = settled − credit is Kandy's.
   ========================================================================== */

update public.utility_config set funding_fee = 100 where funding_fee = 70;
alter table public.utility_config alter column funding_fee set default 100;

alter table public.utility_wallet_fundings
  add column if not exists margin integer check (margin is null or margin >= 0);

create or replace function public.utility_wallet_fund(
  p_external_ref text, p_account_number text, p_session_id text,
  p_received integer, p_settled integer, p_fee integer, p_raw jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user   uuid;
  v_f      public.utility_wallet_fundings;
  v_credit integer;
  v_res    jsonb;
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

  /* What the wallet receives: the customer pays the funding fee they were
     shown; never more than what actually reached Kandy's float. */
  if v_f.id is not null then
    v_credit := least(coalesce(p_settled, 0), coalesce(p_received, 0) - coalesce(v_f.fee_added, 0));
  else
    v_credit := coalesce(p_settled, 0);
  end if;
  if v_credit <= 0 then
    return jsonb_build_object('status', 'nothing_to_credit');
  end if;

  v_res := public.utility_wallet_move(v_user, 'credit', 'bank_funding', v_credit,
             greatest(coalesce(p_received, v_credit) - v_credit, 0),
             'nyra:' || btrim(p_session_id), 'Bank transfer',
             jsonb_build_object('received', p_received, 'settled', p_settled, 'nyraFee', p_fee,
                                'margin', greatest(coalesce(p_settled, 0) - v_credit, 0),
                                'funding', v_f.reference,
                                'sender', p_raw->>'sender_name', 'bank', p_raw->>'sender_bank'));

  if v_f.id is not null and v_res->>'status' in ('ok','duplicate') then
    update public.utility_wallet_fundings
       set status = 'paid', paid_at = coalesce(paid_at, now()),
           credited = coalesce(credited, 0) + case when v_res->>'status' = 'ok' then v_credit else 0 end,
           fee = coalesce(fee, 0) + case when v_res->>'status' = 'ok' then coalesce(p_fee, 0) else 0 end,
           margin = coalesce(margin, 0) + case when v_res->>'status' = 'ok'
                      then greatest(coalesce(p_settled, 0) - v_credit, 0) else 0 end
     where id = v_f.id;
  end if;
  if v_res->>'status' = 'ok' then
    perform public.notify_user(v_user, 'payment', 'Utility wallet funded',
      '₦' || v_credit || ' has been added to your Utility wallet.', null);
  end if;
  return v_res || jsonb_build_object('userId', v_user, 'credited', v_credit);
end;
$$;

/* Managers also see what top-up fees earned. */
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
                     where reason = 'kandy_transfer' and created_at >= v_since),
    'fundingMargin', (select coalesce(sum(margin), 0) from public.utility_wallet_fundings
                     where status = 'paid' and paid_at >= v_since))
  into v_out
  from public.utility_transactions where created_at >= v_since;
  return v_out;
end;
$$;
