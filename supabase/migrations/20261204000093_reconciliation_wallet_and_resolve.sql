/* ==========================================================================
   Finance → Reconciliation: wallet payments + owner "Mark as resolved"
   (owner request, 4 Dec 2026)
   --------------------------------------------------------------------------
   1. Orders paid from Kandy's wallet have no Paystack payment_event: their
      proof is the wallet debit (pay_order_from_wallet). They were all being
      reported as `paid_without_event` (critical). Now:
        • paid + wallet debit for exactly the order total  → not a finding
        • paid via wallet but the debit is missing or a different amount
                                                            → `wallet_debit_mismatch` (critical)
        • paid with neither a Paystack event nor a wallet debit
                                                            → `paid_without_event` (critical), as before
   2. The owner can mark a finding as resolved with a note. Resolved findings
      leave the list (they are listed separately, with who/when/why) and can
      be reopened. Resolving NEVER changes the order or any money: it records
      that a person checked it. Every resolve/reopen is in admin_audit_log.
   ========================================================================== */

create table if not exists public.reconciliation_resolutions (
  issue        text not null check (length(issue) between 3 and 60),
  item_key     text not null check (length(item_key) between 1 and 120),   -- order code or event reference
  note         text not null check (length(btrim(note)) between 3 and 500),
  resolved_by  uuid references public.profiles (id) on delete set null,
  resolved_at  timestamptz not null default now(),
  primary key (issue, item_key)
);
alter table public.reconciliation_resolutions enable row level security;
revoke all on public.reconciliation_resolutions from anon, authenticated;

create or replace function public.admin_reconciliation(p_limit integer default 200)
returns table(issue text, severity text, order_code text, order_total integer, event_ref text,
              event_amount integer, event_status text, detail text, occurred_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then
    raise exception 'Finance is available to admins and the owner only' using errcode = '42501';
  end if;

  return query
  select f.* from (
    /* Paid, but neither a successful Paystack event nor a wallet debit. */
    select 'paid_without_event'::text, 'critical'::text, o.code, o.total, null::text, null::integer, null::text,
           'Order is marked paid but has no successful payment event and no wallet payment.'::text, o.updated_at
      from public.orders o
     where o.paid
       and not exists (select 1 from public.payment_events e where e.order_id = o.id and e.status = 'success')
       and not exists (select 1 from public.wallet_transactions w
                        where w.order_id = o.id and w.type = 'debit' and w.reason = 'order_payment')

    union all
    /* Paid from Kandy's wallet, but the wallet debit doesn't match the order. */
    select 'wallet_debit_mismatch', 'critical', o.code, o.total, min(w.reference), sum(w.amount)::integer, 'wallet',
           'Paid from Kandy''s wallet, but the wallet debit (' || coalesce(sum(w.amount), 0) ||
           ') does not match the order total.', o.updated_at
      from public.orders o
      join public.wallet_transactions w on w.order_id = o.id and w.type = 'debit' and w.reason = 'order_payment'
     where o.paid
       and not exists (select 1 from public.payment_events e where e.order_id = o.id and e.status = 'success')
     group by o.code, o.total, o.updated_at
    having sum(w.amount) is distinct from o.total

    union all
    /* Money arrived against an order that is not marked paid. */
    select 'event_without_paid', 'critical', o.code, o.total, e.reference, e.amount, e.status,
           'A successful payment event exists but the order is not marked paid.', e.created_at
      from public.payment_events e
      join public.orders o on o.id = e.order_id
     where e.status = 'success' and not o.paid

    union all
    /* Successful event with no order attached at all. */
    select 'orphan_event', 'critical', null::text, null::integer, e.reference, e.amount, e.status,
           'Successful payment event is not linked to any order.', e.created_at
      from public.payment_events e
     where e.status = 'success' and e.order_id is null

    union all
    /* Collected amount differs from the order total. */
    select 'amount_mismatch', 'critical', o.code, o.total, e.reference, e.amount, e.status,
           'Payment amount does not match the order total.', e.created_at
      from public.payment_events e
      join public.orders o on o.id = e.order_id
     where e.status = 'success' and e.amount is distinct from o.total

    union all
    /* The order points at a different reference than the one that succeeded. */
    select 'reference_mismatch', 'warning', o.code, o.total, e.reference, e.amount, e.status,
           'Order payment_ref does not match the successful event reference.', e.created_at
      from public.payment_events e
      join public.orders o on o.id = e.order_id
     where e.status = 'success'
       and o.payment_ref is not null
       and o.payment_ref is distinct from e.reference

    union all
    /* More than one successful event for the same order. */
    select 'duplicate_success', 'critical', o.code, o.total, min(e.reference), sum(e.amount)::integer, 'success',
           'Order has ' || count(*) || ' successful payment events.', max(e.created_at)
      from public.payment_events e
      join public.orders o on o.id = e.order_id
     where e.status = 'success'
     group by o.code, o.total
    having count(*) > 1

    union all
    /* Gateway rejected an amount — recorded, never settled. Worth a look. */
    select 'amount_rejected', 'warning', o.code, o.total, e.reference, e.amount, e.status,
           'A payment was refused because the amount did not match.', e.created_at
      from public.payment_events e
      join public.orders o on o.id = e.order_id
     where e.status = 'mismatch'

    union all
    /* A wallet top-up that was started and never completed. */
    select 'funding_never_settled', 'info', null::text, null::integer, i.reference, i.amount, i.status,
           'Wallet funding intent is still pending and was never settled.', i.created_at
      from public.wallet_funding_intents i
     where i.status = 'pending'
  ) f (issue, severity, order_code, order_total, event_ref, event_amount, event_status, detail, occurred_at)
  /* Findings the owner has checked and resolved are listed separately. */
  where not exists (select 1 from public.reconciliation_resolutions r
                     where r.issue = f.issue and r.item_key = coalesce(f.order_code, f.event_ref))
  order by 2, 9 desc
  limit greatest(1, least(coalesce(p_limit, 200), 500));
end;
$$;

/* Owner only: record that a finding was checked. Changes no order or money. */
create or replace function public.admin_reconciliation_resolve(p_issue text, p_key text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := (select auth.uid());
begin
  if not public.is_owner() then
    raise exception 'Only the owner can resolve reconciliation findings.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_note), '') = '' or length(btrim(p_note)) < 3 then
    raise exception 'Add a short note saying what you checked.' using errcode = 'P0001';
  end if;
  insert into public.reconciliation_resolutions (issue, item_key, note, resolved_by)
  values (p_issue, p_key, left(btrim(p_note), 500), v_uid)
  on conflict (issue, item_key) do update
    set note = excluded.note, resolved_by = excluded.resolved_by, resolved_at = now();
  insert into public.admin_audit_log (actor_id, actor_role, action, target_table, target_id, summary, detail)
  values (v_uid, (select role from public.profiles where id = v_uid), 'reconciliation_resolve',
          'reconciliation_resolutions', p_issue || ':' || p_key,
          'Resolved ' || p_issue || ' for ' || p_key, jsonb_build_object('note', left(btrim(p_note), 500)));
  return jsonb_build_object('status', 'resolved');
end;
$$;

create or replace function public.admin_reconciliation_reopen(p_issue text, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := (select auth.uid());
begin
  if not public.is_owner() then
    raise exception 'Only the owner can reopen reconciliation findings.' using errcode = '42501';
  end if;
  delete from public.reconciliation_resolutions where issue = p_issue and item_key = p_key;
  insert into public.admin_audit_log (actor_id, actor_role, action, target_table, target_id, summary, detail)
  values (v_uid, (select role from public.profiles where id = v_uid), 'reconciliation_reopen',
          'reconciliation_resolutions', p_issue || ':' || p_key, 'Reopened ' || p_issue || ' for ' || p_key, '{}'::jsonb);
  return jsonb_build_object('status', 'reopened');
end;
$$;

/* Managers see what was resolved, by whom and why. */
create or replace function public.admin_reconciliation_resolved(p_limit integer default 100)
returns table(issue text, item_key text, note text, resolved_by_name text, resolved_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then
    raise exception 'Finance is available to admins and the owner only' using errcode = '42501';
  end if;
  return query
  select r.issue, r.item_key, r.note, coalesce(nullif(p.display_name, ''), 'Owner'), r.resolved_at
    from public.reconciliation_resolutions r
    left join public.profiles p on p.id = r.resolved_by
   order by r.resolved_at desc
   limit greatest(1, least(coalesce(p_limit, 100), 500));
end;
$$;

revoke all on function public.admin_reconciliation_resolve(text, text, text) from public, anon;
revoke all on function public.admin_reconciliation_reopen(text, text)        from public, anon;
revoke all on function public.admin_reconciliation_resolved(integer)         from public, anon;
grant execute on function public.admin_reconciliation_resolve(text, text, text) to authenticated;
grant execute on function public.admin_reconciliation_reopen(text, text)        to authenticated;
grant execute on function public.admin_reconciliation_resolved(integer)         to authenticated;
