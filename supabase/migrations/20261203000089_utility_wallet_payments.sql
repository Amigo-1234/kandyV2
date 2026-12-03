/* ==========================================================================
   Utilities — pay from Kandy's wallet (alongside Paystack, which is unchanged)
   --------------------------------------------------------------------------
   utility_open() (unchanged)            awaiting_payment
     └─ utility_pay_from_wallet()        → paid        (wallet debited, same
                                                         transaction, row locks)
         └─ deliver() (unchanged)        → processing → delivered | failed
              └─ failed → utility_wallet_refund()  → refunded (wallet credited)

   Both functions are service_role only: they are reached through the
   utilities-purchase / utilities-admin Edge Functions, which identify the
   customer from their session. The amount is always read from the
   transaction row (server-priced), never supplied by the browser.
   ========================================================================== */

/* A new ledger reason so utility spend is distinguishable from food orders.
   kt_wallet_ledger_totals() already reports unknown debit reasons under
   "other_out", so finance totals stay balanced. */
alter table public.wallet_transactions drop constraint if exists wallet_transactions_reason_check;
alter table public.wallet_transactions add constraint wallet_transactions_reason_check
  check (reason in ('funding', 'order_payment', 'refund', 'adjustment', 'reward', 'utility_payment'));

alter table public.utility_events drop constraint if exists utility_events_source_check;
alter table public.utility_events add constraint utility_events_source_check
  check (source in ('paystack','provider','requery','admin','system','wallet'));

alter table public.utility_transactions drop constraint if exists utility_transactions_gateway_check;
alter table public.utility_transactions add constraint utility_transactions_gateway_check
  check (gateway in ('paystack','wallet'));

/* ---- Debit the wallet and mark the purchase paid ------------------------- */

create or replace function public.utility_pay_from_wallet(p_user_id uuid, p_reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row    public.utility_transactions;
  v_wallet public.wallets;
begin
  select * into v_row from public.utility_transactions
   where reference = p_reference and user_id = p_user_id for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;
  if v_row.status <> 'awaiting_payment' then
    return jsonb_build_object('status', v_row.status, 'deliver', false);
  end if;

  select * into v_wallet from public.wallets where user_id = p_user_id for update;

  if v_wallet.user_id is null or v_wallet.status <> 'active'
     or v_wallet.available_balance < v_row.total then
    update public.utility_transactions
       set status = 'payment_failed', gateway = 'wallet', updated_at = now(),
           last_error = case when v_wallet.status = 'frozen' then 'Wallet frozen' else 'Insufficient wallet balance' end
     where id = v_row.id;
    perform public.utility_log(v_row.id, 'wallet', 'payment_failed', 'payment_failed',
      jsonb_build_object('available', coalesce(v_wallet.available_balance, 0), 'required', v_row.total,
                         'wallet_status', v_wallet.status));
    return jsonb_build_object(
      'status', case when v_wallet.status = 'frozen' then 'wallet_frozen' else 'insufficient_funds' end,
      'balance', coalesce(v_wallet.available_balance, 0), 'required', v_row.total, 'deliver', false);
  end if;

  insert into public.wallet_transactions
    (user_id, type, reason, amount, balance_after, reference, description)
  values (p_user_id, 'debit', 'utility_payment', v_row.total, v_wallet.balance - v_row.total,
          'wallet:' || v_row.reference,
          initcap(v_row.service) || ' · ' || upper(v_row.provider) || ' · ' || v_row.biller_code);

  update public.wallets set balance = balance - v_row.total, updated_at = now()
   where user_id = p_user_id;

  update public.utility_transactions
     set status = 'paid', gateway = 'wallet', paid_at = now(), updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, 'wallet', 'paid', 'paid',
    jsonb_build_object('amount', v_row.total, 'balance_after', v_wallet.balance - v_row.total));

  return jsonb_build_object('status', 'paid', 'deliver', true,
                            'balance', v_wallet.available_balance - v_row.total);
end;
$$;

/* ---- Put the money back after a failed purchase -------------------------- */

create or replace function public.utility_wallet_refund(p_reference text, p_source text default 'system')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row    public.utility_transactions;
  v_wallet public.wallets;
  v_ref    text := 'wallet:refund:' || p_reference;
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
  /* Only a purchase that definitely failed is refunded. Never a delivered or
     in-flight one. */
  if v_row.status not in ('failed','refund_pending','refund_failed') or v_row.paid_at is null then
    perform public.utility_log(v_row.id, p_source, 'refund_refused', v_row.status, '{}'::jsonb);
    return jsonb_build_object('status', v_row.status, 'changed', false);
  end if;
  /* Belt and braces: the unique ledger reference means a credit can only
     ever be written once for this purchase. */
  if exists (select 1 from public.wallet_transactions where reference = v_ref) then
    update public.utility_transactions set status = 'refunded', refunded_at = coalesce(refunded_at, now()),
           updated_at = now() where id = v_row.id;
    return jsonb_build_object('status', 'refunded', 'changed', false);
  end if;

  select * into v_wallet from public.wallets where user_id = v_row.user_id for update;
  if v_wallet.user_id is null then
    update public.utility_transactions set status = 'refund_failed', updated_at = now(),
           last_error = 'Customer wallet not found' where id = v_row.id;
    perform public.utility_log(v_row.id, p_source, 'refund_failed', 'refund_failed',
      jsonb_build_object('error', 'wallet not found'));
    return jsonb_build_object('status', 'refund_failed', 'changed', true);
  end if;

  insert into public.wallet_transactions
    (user_id, type, reason, amount, balance_after, reference, description)
  values (v_row.user_id, 'credit', 'refund', v_row.total, v_wallet.balance + v_row.total, v_ref,
          'Refund · ' || initcap(v_row.service) || ' · ' || upper(v_row.provider) || ' · ' || v_row.biller_code);

  update public.wallets set balance = balance + v_row.total, updated_at = now()
   where user_id = v_row.user_id;

  update public.utility_transactions
     set status = 'refunded', refunded_at = now(), updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, p_source, 'refunded', 'refunded',
    jsonb_build_object('to', 'wallet', 'amount', v_row.total));

  perform public.notify_user(v_row.user_id, 'payment', 'Refund completed',
    'Your ₦' || v_row.total || ' has been returned to your Kandy''s wallet.', v_row.reference);

  return jsonb_build_object('status', 'refunded', 'changed', true);
end;
$$;

/* The receipt shows how it was paid. */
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

revoke all on function public.utility_pay_from_wallet(uuid, text) from public, anon, authenticated;
revoke all on function public.utility_wallet_refund(text, text)   from public, anon, authenticated;
grant execute on function public.utility_pay_from_wallet(uuid, text) to service_role;
grant execute on function public.utility_wallet_refund(text, text)   to service_role;
