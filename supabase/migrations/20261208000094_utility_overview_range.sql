/* ==========================================================================
   Utilities overview: pick a date range (owner request, 8 Dec 2026)
   --------------------------------------------------------------------------
   The overview only ever reported a trailing "last N days" window, capped at
   366, so it could not answer "yesterday" or "all time" — both of which the
   owner asked for. This replaces the p_days signature with an explicit range:

     p_from  lower bound (inclusive). NULL  → from the very beginning.
     p_to    upper bound (exclusive). NULL  → up to now (and beyond).

   The caller computes Africa/Lagos calendar-day boundaries (midnight UTC+1,
   no DST) and passes them, so "Today", "Yesterday", "Last 7 days" and
   "All time" all mean exactly what they say. Nothing else changes: still
   read-only (STABLE), still manager-gated, same figures.

   The old admin_utility_overview(p_days integer) is LEFT IN PLACE on purpose.
   The front end is static and can deploy on a different clock from the
   database, so for the length of a deploy an old page may still call the
   p_days version while a new page calls this one. They are distinct overloads
   (different argument names), so PostgREST resolves each unambiguously by the
   named arguments it is given — as long as nobody calls it with no arguments
   at all, which neither the front end nor the tests do.
   ========================================================================== */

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

revoke all on function public.admin_utility_overview(timestamptz, timestamptz) from public, anon;
grant execute on function public.admin_utility_overview(timestamptz, timestamptz) to authenticated;
