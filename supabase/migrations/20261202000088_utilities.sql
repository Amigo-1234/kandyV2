/* ==========================================================================
   0088 — Utilities: airtime, data, electricity, cable TV, internet
   --------------------------------------------------------------------------
   Same shape as order payments and wallet funding: every decision about
   money is made HERE, against server-held state. Edge Functions only verify
   signatures, talk to Paystack / the bills provider, and call these RPCs.

     customer  ─► utilities-purchase ─► utility_open()            awaiting_payment
     Paystack  ─► paystack-webhook   ─► settle_utility_payment()   paid
                                     ─► utility_claim()            processing
     provider  ◄─ pay / requery      ─► utility_record()           delivered | pending | failed
     failed after payment            ─► utility_refund_update()    refund_pending → refunded

   The browser can READ its own rows through my_utility_* RPCs and nothing
   else. It holds no grant on any table here and cannot execute a single
   write function: those are service_role only.

   NOT LIVE BY DEFAULT. utility_config.live starts false; utility_open()
   refuses every purchase until the OWNER switches it on in the admin panel
   (admin_utility_set_live), after the provider keys are configured.
   ========================================================================== */

begin;

/* ---- Settings ------------------------------------------------------------ */

create table if not exists public.utility_config (
  id         boolean primary key default true check (id),   -- exactly one row
  live       boolean     not null default false,
  provider   text        not null default 'nyra' check (provider in ('nyra','vtpass')),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.utility_config (id) values (true) on conflict (id) do nothing;

create table if not exists public.utility_settings (
  service    text primary key check (service in ('airtime','data','electricity','cable','internet')),
  enabled    boolean     not null default true,
  fee        integer     not null default 0 check (fee between 0 and 5000),   -- naira, flat per purchase
  min_amount integer     not null check (min_amount > 0),
  max_amount integer     not null check (max_amount >= min_amount),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
/* Fees: Paystack takes ~1.5% (+₦100 from ₦2,500); provider commission is
   ~1.5–3.5%. Small airtime/data sales cover themselves; larger bill payments
   need a small fee or they lose money. Editable in Admin → Utilities. */
insert into public.utility_settings (service, fee, min_amount, max_amount) values
  ('airtime',     0,     50,  50000),
  ('data',        0,     50, 100000),
  ('electricity', 100, 1000, 500000),
  ('cable',       100,  500, 200000),
  ('internet',    100,  500, 200000)
on conflict (service) do nothing;
/* Nyra's API has no internet (Spectranet/Smile) products: off until a
   provider that offers them is connected. */
update public.utility_settings set enabled = false where service = 'internet' and updated_by is null;

/* ---- Transactions -------------------------------------------------------- */

create table if not exists public.utility_transactions (
  id                  uuid primary key default gen_random_uuid(),
  reference           text not null unique check (reference ~ '^KTU-[0-9A-F]{18}$'),
  user_id             uuid references public.profiles (id) on delete set null,
  service             text not null check (service in ('airtime','data','electricity','cable','internet')),
  provider            text not null check (provider ~ '^[a-z0-9-]{2,32}$'),    -- mtn, bedc, gotv…
  biller_code         text not null check (length(btrim(biller_code)) between 4 and 32),
  variation_code      text check (variation_code is null or length(variation_code) <= 80),
  product_name        text check (product_name is null or length(product_name) <= 120),
  meter_type          text check (meter_type in ('prepaid','postpaid')),
  contact_phone       text check (contact_phone is null or contact_phone ~ '^0[789][01][0-9]{8}$'),
  customer_name       text check (customer_name is null or length(customer_name) <= 160),
  amount              integer not null check (amount > 0),
  fee                 integer not null default 0 check (fee >= 0),
  total               integer generated always as (amount + fee) stored,
  status              text not null default 'awaiting_payment' check (status in (
                        'awaiting_payment','payment_failed','expired','mismatch',
                        'paid','processing','pending','delivered','failed',
                        'refund_pending','refunded','refund_failed')),
  gateway             text not null default 'paystack',
  aggregator          text not null default 'nyra',
  provider_request_id text unique,
  provider_txn_id     text,
  token               text check (token is null or length(token) <= 400),
  token_units         text check (token_units is null or length(token_units) <= 60),
  cost                numeric(12,2),
  commission          numeric(12,2),
  attempts            smallint not null default 0,
  last_error          text check (last_error is null or length(last_error) <= 400),
  created_at          timestamptz not null default now(),
  paid_at             timestamptz,
  delivered_at        timestamptz,
  failed_at           timestamptz,
  refunded_at         timestamptz,
  updated_at          timestamptz not null default now()
);

create index if not exists utility_transactions_user_idx   on public.utility_transactions (user_id, created_at desc);
create index if not exists utility_transactions_status_idx on public.utility_transactions (status, updated_at);
create index if not exists utility_transactions_created_idx on public.utility_transactions (created_at desc);

create table if not exists public.utility_events (
  id             uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.utility_transactions (id) on delete cascade,
  source         text not null check (source in ('paystack','provider','requery','admin','system')),
  kind           text not null,
  status         text,
  detail         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists utility_events_txn_idx on public.utility_events (transaction_id, created_at);

alter table public.utility_config       enable row level security;
alter table public.utility_settings     enable row level security;
alter table public.utility_transactions enable row level security;
alter table public.utility_events       enable row level security;

/* No direct table access for anyone outside the server. Every read goes
   through an RPC below that decides what the caller may see. */
revoke all on public.utility_config, public.utility_settings,
              public.utility_transactions, public.utility_events
  from anon, authenticated;

/* ---- Internal helpers ---------------------------------------------------- */

create or replace function public.utility_log(
  p_txn uuid, p_source text, p_kind text, p_status text, p_detail jsonb default '{}'::jsonb
) returns void language sql security definer set search_path = public as $$
  insert into public.utility_events (transaction_id, source, kind, status, detail)
  values (p_txn, p_source, p_kind, p_status, coalesce(p_detail, '{}'::jsonb));
$$;

/* What a CUSTOMER sees for each internal status. */
create or replace function public.utility_customer_status(p_status text)
returns text language sql immutable as $$
  select case
    when p_status = 'delivered'                                   then 'successful'
    when p_status in ('paid','processing','pending')              then 'processing'
    when p_status = 'awaiting_payment'                            then 'pending'
    when p_status in ('refund_pending')                           then 'refund_pending'
    when p_status = 'refunded'                                    then 'reversed'
    when p_status in ('failed','refund_failed')                   then 'failed'
    else 'cancelled'   -- payment_failed, expired, mismatch
  end;
$$;

/* ---- Public settings (anyone may read; used to show/hide services) ------- */

create or replace function public.utility_public_settings()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'live',     c.live,
    'provider', c.provider,
    'services', coalesce((select jsonb_object_agg(s.service, jsonb_build_object(
                  'enabled', s.enabled, 'fee', s.fee,
                  'min', s.min_amount, 'max', s.max_amount))
                from public.utility_settings s), '{}'::jsonb))
  from public.utility_config c;
$$;

/* ---- 1. Open a purchase (server-priced) ---------------------------------- */

create or replace function public.utility_open(
  p_user_id        uuid,
  p_service        text,
  p_provider       text,
  p_biller_code    text,
  p_amount         integer,
  p_variation_code text default null,
  p_product_name   text default null,
  p_meter_type     text default null,
  p_contact_phone  text default null,
  p_customer_name  text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_cfg  public.utility_config;
  v_set  public.utility_settings;
  v_ref  text;
  v_row  public.utility_transactions;
  v_open integer;
begin
  select * into v_cfg from public.utility_config where id;
  if not coalesce(v_cfg.live, false) then
    raise exception 'Utility payments are not live yet.' using errcode = 'P0001';
  end if;

  select * into v_set from public.utility_settings where service = p_service;
  if v_set.service is null or not v_set.enabled then
    raise exception 'That service is not available right now.' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount < v_set.min_amount or p_amount > v_set.max_amount then
    raise exception 'Amount must be between ₦% and ₦%.', v_set.min_amount, v_set.max_amount
      using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'Unknown customer.' using errcode = 'P0001';
  end if;

  /* Abuse brake: a customer opening checkout after checkout without paying. */
  select count(*) into v_open from public.utility_transactions
   where user_id = p_user_id and status = 'awaiting_payment'
     and created_at > now() - interval '15 minutes';
  if v_open >= 5 then
    raise exception 'Too many unfinished payments. Please wait a few minutes.' using errcode = 'P0001';
  end if;

  v_ref := 'KTU-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 18));

  insert into public.utility_transactions (
    reference, user_id, service, provider, biller_code, variation_code, product_name,
    meter_type, contact_phone, customer_name, amount, fee, aggregator)
  values (
    v_ref, p_user_id, p_service, p_provider, btrim(p_biller_code), p_variation_code,
    left(p_product_name, 120), p_meter_type, p_contact_phone, left(p_customer_name, 160),
    p_amount, v_set.fee, v_cfg.provider)
  returning * into v_row;

  perform public.utility_log(v_row.id, 'system', 'opened', v_row.status,
    jsonb_build_object('amount', v_row.amount, 'fee', v_row.fee));

  return jsonb_build_object('reference', v_row.reference, 'amount', v_row.amount,
                            'fee', v_row.fee, 'total', v_row.total);
end;
$$;

/* ---- 2. Settle the Paystack payment (idempotent) ------------------------- */

create or replace function public.settle_utility_payment(
  p_reference      text,
  p_amount         integer,    -- naira, from the signed Paystack payload
  p_currency       text,
  p_gateway_status text,
  p_source         text,
  p_raw            jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row public.utility_transactions;
begin
  select * into v_row from public.utility_transactions
   where reference = p_reference for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;

  /* Second delivery of the same event, or a browser callback after the
     webhook: nothing to do. */
  if v_row.status <> 'awaiting_payment' then
    perform public.utility_log(v_row.id, 'paystack', 'replay', v_row.status,
      jsonb_build_object('source', p_source, 'gateway_status', p_gateway_status));
    return jsonb_build_object('status', v_row.status, 'deliver', false);
  end if;

  if p_gateway_status <> 'success' then
    update public.utility_transactions
       set status = 'payment_failed', updated_at = now()
     where id = v_row.id;
    perform public.utility_log(v_row.id, 'paystack', 'payment_failed', 'payment_failed',
      jsonb_build_object('source', p_source, 'gateway_status', p_gateway_status));
    return jsonb_build_object('status', 'payment_failed', 'deliver', false);
  end if;

  if upper(coalesce(p_currency, '')) <> 'NGN' or p_amount is distinct from v_row.total then
    update public.utility_transactions
       set status = 'mismatch', updated_at = now(),
           last_error = format('Paid %s %s, expected NGN %s', p_currency, p_amount, v_row.total)
     where id = v_row.id;
    perform public.utility_log(v_row.id, 'paystack', 'mismatch', 'mismatch',
      jsonb_build_object('amount', p_amount, 'currency', p_currency, 'expected', v_row.total, 'raw', p_raw));
    return jsonb_build_object('status', 'mismatch', 'deliver', false);
  end if;

  update public.utility_transactions
     set status = 'paid', paid_at = now(), updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, 'paystack', 'paid', 'paid',
    jsonb_build_object('source', p_source, 'amount', p_amount));

  return jsonb_build_object('status', 'paid', 'deliver', true);
end;
$$;

/* ---- 3. Claim a paid purchase for delivery (exactly once) ---------------- */

create or replace function public.utility_claim(p_reference text, p_request_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row public.utility_transactions;
begin
  update public.utility_transactions
     set status = 'processing', attempts = attempts + 1,
         provider_request_id = p_request_id, updated_at = now()
   where reference = p_reference and status = 'paid'
  returning * into v_row;

  /* Not 'paid' (already claimed, delivered, refunded…): the caller stops.
     This single UPDATE is what makes double delivery impossible. */
  if v_row.id is null then return null; end if;

  perform public.utility_log(v_row.id, 'system', 'claimed', 'processing',
    jsonb_build_object('request_id', p_request_id, 'attempt', v_row.attempts));
  return to_jsonb(v_row);
end;
$$;

/* ---- 4. Record the provider's answer ------------------------------------- */

create or replace function public.utility_record(
  p_reference   text,
  p_status      text,               -- delivered | pending | failed
  p_source      text,               -- provider | requery | admin
  p_token       text default null,
  p_units       text default null,
  p_cost        numeric default null,
  p_commission  numeric default null,
  p_provider_txn text default null,
  p_error       text default null,
  p_raw         jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row   public.utility_transactions;
  v_label text;
begin
  if p_status not in ('delivered','pending','failed') then
    raise exception 'Invalid status %', p_status using errcode = '22023';
  end if;

  select * into v_row from public.utility_transactions
   where reference = p_reference for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;

  /* Only an in-flight purchase can change outcome. A late or replayed
     answer for a finished one is logged and ignored. */
  if v_row.status not in ('processing','pending') then
    perform public.utility_log(v_row.id, p_source, 'ignored_result', v_row.status,
      jsonb_build_object('reported', p_status, 'raw', p_raw));
    return jsonb_build_object('status', v_row.status, 'refund', false, 'changed', false);
  end if;

  update public.utility_transactions set
    status          = p_status,
    token           = coalesce(left(p_token, 400), token),
    token_units     = coalesce(left(p_units, 60), token_units),
    cost            = coalesce(p_cost, cost),
    commission      = coalesce(p_commission, commission),
    provider_txn_id = coalesce(p_provider_txn, provider_txn_id),
    last_error      = case when p_status = 'failed' then left(p_error, 400) else last_error end,
    delivered_at    = case when p_status = 'delivered' then now() else delivered_at end,
    failed_at       = case when p_status = 'failed' then now() else failed_at end,
    updated_at      = now()
  where id = v_row.id
  returning * into v_row;

  perform public.utility_log(v_row.id, p_source, 'result', p_status,
    jsonb_build_object('error', p_error, 'raw', p_raw));

  v_label := case v_row.service
    when 'airtime' then 'Airtime' when 'data' then 'Data'
    when 'electricity' then 'Electricity' when 'cable' then 'Cable TV'
    else 'Internet' end;

  if p_status = 'delivered' and v_row.user_id is not null then
    perform public.notify_user(v_row.user_id, 'payment',
      v_label || ' payment successful',
      case when v_row.service = 'electricity' and v_row.token is not null
           then 'Your token: ' || v_row.token
           else 'Your ₦' || v_row.amount || ' ' || lower(v_label) || ' purchase was delivered.' end,
      v_row.reference);
  elsif p_status = 'failed' and v_row.user_id is not null then
    perform public.notify_user(v_row.user_id, 'payment',
      v_label || ' payment failed',
      'We couldn''t complete your ₦' || v_row.amount || ' ' || lower(v_label) ||
      ' purchase. Your ₦' || v_row.total || ' is being refunded.',
      v_row.reference);
  end if;

  return jsonb_build_object('status', v_row.status, 'changed', true,
                            'refund', p_status = 'failed' and v_row.paid_at is not null);
end;
$$;

/* ---- 4b. Late electricity token --------------------------------------------
   Some providers (Nyra) confirm a purchase before the token is vended and
   send the token later by webhook. This may ONLY fill a missing token on a
   delivered purchase — it can't change status, amount or anything else. */
create or replace function public.utility_set_token(
  p_reference text, p_token text, p_units text default null, p_source text default 'provider'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_row public.utility_transactions;
begin
  if coalesce(btrim(p_token), '') = '' then
    return jsonb_build_object('changed', false);
  end if;
  update public.utility_transactions
     set token = left(btrim(p_token), 400), token_units = coalesce(left(p_units, 60), token_units), updated_at = now()
   where reference = p_reference and status = 'delivered' and token is null
  returning * into v_row;
  if v_row.id is null then return jsonb_build_object('changed', false); end if;
  perform public.utility_log(v_row.id, p_source, 'token', 'delivered', '{}'::jsonb);
  if v_row.user_id is not null then
    perform public.notify_user(v_row.user_id, 'payment', 'Your electricity token',
      'Token: ' || v_row.token, v_row.reference);
  end if;
  return jsonb_build_object('changed', true);
end;
$$;

/* ---- 5. Refund bookkeeping ------------------------------------------------ */

create or replace function public.utility_refund_update(
  p_reference text, p_state text, p_source text, p_raw jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_row public.utility_transactions;
begin
  if p_state not in ('refund_pending','refunded','refund_failed') then
    raise exception 'Invalid refund state %', p_state using errcode = '22023';
  end if;
  select * into v_row from public.utility_transactions where reference = p_reference for update;
  if v_row.id is null then
    raise exception 'Unknown utility reference %', p_reference using errcode = 'P0002';
  end if;

  /* Refunds only ever follow a failure (or each other). A delivered purchase
     can never be refunded through this path. */
  if not (v_row.status in ('failed','refund_pending','refund_failed')
          or (v_row.status = 'mismatch' and p_source = 'admin')) then
    perform public.utility_log(v_row.id, p_source, 'refund_refused', v_row.status,
      jsonb_build_object('wanted', p_state));
    return jsonb_build_object('status', v_row.status, 'changed', false);
  end if;
  if v_row.status = 'refunded' then
    return jsonb_build_object('status', 'refunded', 'changed', false);
  end if;

  update public.utility_transactions
     set status = p_state,
         refunded_at = case when p_state = 'refunded' then now() else refunded_at end,
         updated_at = now()
   where id = v_row.id;
  perform public.utility_log(v_row.id, p_source, p_state, p_state, coalesce(p_raw, '{}'::jsonb));

  if p_state = 'refunded' and v_row.user_id is not null then
    perform public.notify_user(v_row.user_id, 'payment', 'Refund completed',
      'Your ₦' || v_row.total || ' refund has been sent back to your payment method.', v_row.reference);
  end if;
  return jsonb_build_object('status', p_state, 'changed', true);
end;
$$;

/* ---- 6. Housekeeping for the scheduled requery --------------------------- */

create or replace function public.utility_due(p_limit integer default 25)
returns setof public.utility_transactions language sql stable security definer set search_path = public as $$
  select * from public.utility_transactions
   where (status in ('processing','pending') and updated_at < now() - interval '2 minutes' and attempts < 30)
      or (status = 'paid' and paid_at < now() - interval '1 minute')
      or (status = 'failed' and paid_at is not null and failed_at < now() - interval '1 minute')
   order by updated_at
   limit greatest(1, least(p_limit, 100));
$$;

/* A requery of an in-flight purchase re-reads the outcome; it must not hold
   the row in 'processing' forever, so the attempt counter is bumped here. */
create or replace function public.utility_touch(p_reference text)
returns void language sql security definer set search_path = public as $$
  update public.utility_transactions set attempts = attempts + 1, updated_at = now()
   where reference = p_reference and status in ('processing','pending');
$$;

create or replace function public.utility_expire_stale()
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.utility_transactions set status = 'expired', updated_at = now()
   where status = 'awaiting_payment' and created_at < now() - interval '2 hours';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

/* ---- 7. Customer reads ---------------------------------------------------- */

create or replace function public.my_utility_transactions(p_service text default null, p_limit integer default 30)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(r order by r->>'createdAt' desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'id', t.reference, 'service', t.service, 'provider', t.provider,
      'account', t.biller_code, 'product', t.product_name, 'customerName', t.customer_name,
      'amount', t.amount, 'fee', t.fee, 'total', t.total,
      'status', public.utility_customer_status(t.status),
      'token', t.token, 'units', t.token_units,
      'createdAt', t.created_at, 'deliveredAt', t.delivered_at) as r
    from public.utility_transactions t
    where t.user_id = auth.uid()
      and t.status not in ('awaiting_payment','expired')
      and (p_service is null or t.service = p_service)
    order by t.created_at desc
    limit greatest(1, least(coalesce(p_limit, 30), 100))
  ) x;
$$;

create or replace function public.my_utility_transaction(p_reference text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
      'id', t.reference, 'service', t.service, 'provider', t.provider,
      'account', t.biller_code, 'product', t.product_name, 'customerName', t.customer_name,
      'amount', t.amount, 'fee', t.fee, 'total', t.total,
      'status', public.utility_customer_status(t.status),
      'token', t.token, 'units', t.token_units,
      'createdAt', t.created_at, 'deliveredAt', t.delivered_at)
    from public.utility_transactions t
   where t.reference = p_reference and t.user_id = auth.uid();
$$;

/* ---- 8. Admin reads (staff+ see the list; money totals are manager+) ------ */

create or replace function public.admin_utility_transactions(
  p_status text default null, p_service text default null, p_search text default null,
  p_limit integer default 50, p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := nullif(btrim(coalesce(p_search, '')), '');
  v_out jsonb;
begin
  if not public.is_admin() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  with f as (
    select t.*, p.display_name as customer_display, p.phone as customer_phone
      from public.utility_transactions t
      left join public.profiles p on p.id = t.user_id
     where t.status <> 'awaiting_payment'
       and (p_status is null or p_status = 'all' or t.status = p_status
            or (p_status = 'attention' and t.status in ('pending','processing','failed','refund_failed','mismatch')))
       and (p_service is null or p_service = 'all' or t.service = p_service)
       and (v_q is null or t.reference ilike '%' || v_q || '%' or t.biller_code ilike '%' || v_q || '%'
            or coalesce(t.contact_phone, '') ilike '%' || v_q || '%'
            or coalesce(p.display_name, '') ilike '%' || v_q || '%')
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'reference', f.reference, 'service', f.service, 'provider', f.provider,
        'account', f.biller_code, 'product', f.product_name, 'customerName', f.customer_name,
        'customer', f.customer_display, 'customerPhone', f.customer_phone,
        'amount', f.amount, 'fee', f.fee, 'total', f.total, 'status', f.status,
        'attempts', f.attempts, 'lastError', f.last_error,
        'createdAt', f.created_at, 'paidAt', f.paid_at, 'deliveredAt', f.delivered_at)
        order by f.created_at desc)
      from (select * from f order by created_at desc
             limit greatest(1, least(coalesce(p_limit, 50), 200)) offset greatest(0, coalesce(p_offset, 0))) f),
      '[]'::jsonb))
  into v_out;
  return v_out;
end;
$$;

create or replace function public.admin_utility_transaction(p_reference text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_t public.utility_transactions; v_out jsonb;
begin
  if not public.is_admin() then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into v_t from public.utility_transactions where reference = p_reference;
  if v_t.id is null then return null; end if;
  select jsonb_build_object(
    'transaction', to_jsonb(v_t) - 'token' ||
       jsonb_build_object('token', case when public.is_manager() then v_t.token end,
                          'canAct', public.is_manager()),
    'events', coalesce((select jsonb_agg(jsonb_build_object(
        'source', e.source, 'kind', e.kind, 'status', e.status, 'at', e.created_at,
        'detail', e.detail - 'raw') order by e.created_at)
      from public.utility_events e where e.transaction_id = v_t.id), '[]'::jsonb))
  into v_out;
  return v_out;
end;
$$;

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
         where status = 'delivered' and created_at >= v_since group by service) s), '{}'::jsonb))
  into v_out
  from public.utility_transactions where created_at >= v_since;
  return v_out;
end;
$$;

create or replace function public.admin_utility_settings()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  return jsonb_build_object(
    'config', (select to_jsonb(c) - 'id' from public.utility_config c where c.id),
    'canGoLive', public.is_owner(),
    'services', coalesce((select jsonb_agg(to_jsonb(s) order by array_position(
        array['airtime','data','electricity','cable','internet'], s.service))
      from public.utility_settings s), '[]'::jsonb));
end;
$$;

/* ---- 9. Admin writes -------------------------------------------------------- */

create or replace function public.admin_utility_save(
  p_service text, p_enabled boolean, p_fee integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old public.utility_settings; v_role text;
begin
  if not public.is_manager() then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_fee is null or p_fee < 0 or p_fee > 5000 then
    raise exception 'Fee must be between ₦0 and ₦5,000.' using errcode = '22023';
  end if;
  select * into v_old from public.utility_settings where service = p_service for update;
  if v_old.service is null then raise exception 'Unknown service' using errcode = '22023'; end if;

  update public.utility_settings
     set enabled = coalesce(p_enabled, enabled), fee = p_fee,
         updated_by = auth.uid(), updated_at = now()
   where service = p_service;

  select role into v_role from public.profiles where id = auth.uid();
  insert into public.admin_audit_log (actor_id, actor_role, action, target_table, target_id, summary, detail)
  values (auth.uid(), coalesce(v_role, 'admin'), 'utility_settings_update', 'utility_settings', p_service,
    format('Utilities · %s: %s, fee ₦%s', p_service,
      case when coalesce(p_enabled, v_old.enabled) then 'on' else 'off' end, p_fee),
    jsonb_build_object('before', to_jsonb(v_old), 'enabled', p_enabled, 'fee', p_fee));

  return public.admin_utility_settings();
end;
$$;

/* Going live moves real money: owner only, always audited. */
create or replace function public.admin_utility_set_live(p_live boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_role text;
begin
  if not public.is_owner() then
    raise exception 'Only the owner can switch utility payments on or off.' using errcode = '42501';
  end if;
  update public.utility_config set live = coalesce(p_live, false),
         updated_by = auth.uid(), updated_at = now() where id;
  select role into v_role from public.profiles where id = auth.uid();
  insert into public.admin_audit_log (actor_id, actor_role, action, target_table, target_id, summary, detail)
  values (auth.uid(), coalesce(v_role, 'owner'), 'utility_live', 'utility_config', 'live',
    case when p_live then 'Utilities switched LIVE' else 'Utilities switched to demo (off)' end,
    jsonb_build_object('live', p_live));
  return public.admin_utility_settings();
end;
$$;

/* The scheduled requery's shared secret, from Vault. Service role only;
   plpgsql so a database without Vault can still create it. */
create or replace function public.utility_requery_secret()
returns text language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  select decrypted_secret into v from vault.decrypted_secrets where name = 'utilities_requery_secret';
  return v;
exception when others then
  return null;
end;
$$;

/* Lets the utilities-admin Edge Function confirm, AS THE CALLER, that they
   may act — before it uses its own service-role powers. */
create or replace function public.admin_utility_can_act()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_manager();
$$;

/* ---- 10. Grants ------------------------------------------------------------- */

revoke all on function public.utility_log(uuid,text,text,text,jsonb)                       from public, anon, authenticated;
revoke all on function public.utility_customer_status(text)                                from public, anon, authenticated;
revoke all on function public.utility_open(uuid,text,text,text,integer,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.settle_utility_payment(text,integer,text,text,text,jsonb)    from public, anon, authenticated;
revoke all on function public.utility_claim(text,text)                                     from public, anon, authenticated;
revoke all on function public.utility_record(text,text,text,text,text,numeric,numeric,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.utility_refund_update(text,text,text,jsonb)                  from public, anon, authenticated;
revoke all on function public.utility_set_token(text,text,text,text)                       from public, anon, authenticated;
revoke all on function public.utility_due(integer)                                         from public, anon, authenticated;
revoke all on function public.utility_touch(text)                                          from public, anon, authenticated;
revoke all on function public.utility_expire_stale()                                       from public, anon, authenticated;
revoke all on function public.utility_requery_secret()                                     from public, anon, authenticated;

grant execute on function public.utility_open(uuid,text,text,text,integer,text,text,text,text,text) to service_role;
grant execute on function public.settle_utility_payment(text,integer,text,text,text,jsonb)    to service_role;
grant execute on function public.utility_claim(text,text)                                     to service_role;
grant execute on function public.utility_record(text,text,text,text,text,numeric,numeric,text,text,jsonb) to service_role;
grant execute on function public.utility_refund_update(text,text,text,jsonb)                  to service_role;
grant execute on function public.utility_set_token(text,text,text,text)                       to service_role;
grant execute on function public.utility_due(integer)                                         to service_role;
grant execute on function public.utility_touch(text)                                          to service_role;
grant execute on function public.utility_expire_stale()                                       to service_role;
grant execute on function public.utility_requery_secret()                                     to service_role;

revoke all on function public.utility_public_settings() from public;
grant execute on function public.utility_public_settings() to anon, authenticated;

revoke all on function public.my_utility_transactions(text,integer) from public, anon;
revoke all on function public.my_utility_transaction(text)          from public, anon;
grant execute on function public.my_utility_transactions(text,integer) to authenticated;
grant execute on function public.my_utility_transaction(text)          to authenticated;

revoke all on function public.admin_utility_transactions(text,text,text,integer,integer) from public, anon;
revoke all on function public.admin_utility_transaction(text)  from public, anon;
revoke all on function public.admin_utility_overview(integer)  from public, anon;
revoke all on function public.admin_utility_settings()         from public, anon;
revoke all on function public.admin_utility_save(text,boolean,integer) from public, anon;
revoke all on function public.admin_utility_set_live(boolean)  from public, anon;
revoke all on function public.admin_utility_can_act()          from public, anon;
grant execute on function public.admin_utility_transactions(text,text,text,integer,integer) to authenticated;
grant execute on function public.admin_utility_transaction(text)  to authenticated;
grant execute on function public.admin_utility_overview(integer)  to authenticated;
grant execute on function public.admin_utility_settings()         to authenticated;
grant execute on function public.admin_utility_save(text,boolean,integer) to authenticated;
grant execute on function public.admin_utility_set_live(boolean)  to authenticated;
grant execute on function public.admin_utility_can_act()          to authenticated;

commit;

/* ==========================================================================
   Scheduled requery — every 5 minutes
   --------------------------------------------------------------------------
   Separate from the transaction above so a project without pg_cron still
   gets every table and function. The job POSTs to the utilities-requery
   Edge Function with a shared secret held in Vault, GENERATED randomly here
   the first time: it never appears in this file or in any chat, and the
   function reads the same value back from Vault. The function does nothing while utilities are
   not live.
   ========================================================================== */
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
    if not exists (select 1 from vault.secrets where name = 'utilities_requery_url') then
      perform vault.create_secret(
        'https://opnddlqzdetysqozafko.supabase.co/functions/v1/utilities-requery',
        'utilities_requery_url', 'Edge Function that rechecks in-flight utility purchases');
    end if;
    if not exists (select 1 from vault.secrets where name = 'utilities_requery_secret') then
      perform vault.create_secret(
        replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
        'utilities_requery_secret', 'Shared secret between pg_cron and utilities-requery');
    end if;
    perform cron.unschedule(jobid) from cron.job where jobname = 'utilities-requery';
    perform cron.schedule('utilities-requery', '*/5 * * * *', $job$
      select net.http_post(
        url     := (select decrypted_secret from vault.decrypted_secrets where name = 'utilities_requery_url'),
        headers := jsonb_build_object(
                     'Content-Type', 'application/json',
                     'x-utilities-secret', coalesce((select decrypted_secret from vault.decrypted_secrets
                                                      where name = 'utilities_requery_secret'), '')),
        body    := '{}'::jsonb,
        timeout_milliseconds := 25000)
    $job$);
  end if;
end $$;
