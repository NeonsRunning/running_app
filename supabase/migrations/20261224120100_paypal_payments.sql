-- ---------------------------------------------------------------------------
-- PayPal payments
--
-- Runners can pay with PayPal (and, in the US, Venmo, which PayPal offers in
-- the same buttons) beside a card and ATH Móvil. The money goes to the
-- platform's PayPal Business account, as card payments go to its Stripe
-- account; `events.accepts_card_payments` governs both, since both are money
-- the platform collects and pays out. lib/paypal/ is the app side.
--
-- A PayPal payment is an *order* (PayPal's Orders API v2). The server opens
-- one for the sign-up's amount, the runner approves it in PayPal's window,
-- and only then does the server *capture* it — nothing is charged before.
-- That lets the server look at the sign-up first and simply not capture an
-- order that could no longer confirm it, instead of charging and refunding.
--
-- 1. `paypal_orders` is one row per order opened, whatever became of it:
--      created     opened; the runner may or may not have approved it
--      capturing   claimed by a caller that is capturing it right now
--      pending     captured, but PayPal is still clearing the money (an
--                  eCheck, a review); its webhook reports when it clears
--      completed   the money is ours
--      voided      not to be captured: replaced, or the sign-up could not
--                  take it. No money moved
--      failed      PayPal declined the capture, or the order expired
--    `capture_id` is PayPal's id for the money taken, the one refunds and
--    disputes are reported against.
--
--    A completed payment that cannot become a sign-up after all is refunded
--    in full: `refund_reason` is set first, `refunded_at` once PayPal took
--    the refund, and `refunding_at` claims the attempt so two callers do not
--    refund twice — as `ath_movil_button_payments` does.
--
--    Service role only: the table holds what the server decided, and runners
--    learn about their payment through the app.
--
-- 2. `confirm_paypal_payment()` turns a completed order into a confirmed
--    sign-up, with the checks `confirm_registration_payment()` makes for a
--    card. It is idempotent: a sign-up already confirmed or cancelled comes
--    back unchanged, and the caller compares its `paypal_order_id` with the
--    order's to tell a duplicate. The sign-up is recorded as
--    `payment_method = 'paypal'` with the capture id as `payment_reference`.
--
-- 3. `cancel_unpaid_paypal_registration()` is `cancel_unpaid_registration()`
--    for a PayPal capture refunded in full or lost to a dispute.
--
-- 4. `admin_payment_kpis()` counts PayPal beside card and ATH Móvil. Its
--    latest definition (20261209120000_admin_payment_kpis.sql) with two
--    columns added; the return type changes, so it is dropped first.
--
-- 5. pg_cron runs /api/cron/paypal-sweep every minute while an order is
--    being captured, clearing, unsettled, or owed a refund.
-- ---------------------------------------------------------------------------

-- 1 ---------------------------------------------------------------------------

create table public.paypal_orders (
  order_id text primary key check (order_id ~ '^[A-Za-z0-9-]{1,64}$'),
  registration_id uuid references public.registrations (id) on delete set null,
  -- Kept for the refund email when the sign-up is gone.
  event_id uuid references public.events (id) on delete set null,
  runner_id uuid references auth.users (id) on delete set null,
  email text,
  amount numeric(10, 2) not null check (amount > 0),
  status text not null default 'created' check (
    status in ('created', 'capturing', 'pending', 'completed', 'voided', 'failed')
  ),
  capturing_at timestamptz,
  capture_id text unique check (capture_id ~ '^[A-Za-z0-9-]{1,64}$'),
  -- What PayPal says was captured.
  paid_total numeric(10, 2),
  completed_at timestamptz,
  -- When it confirmed its sign-up, or was found to be money to give back.
  settled_at timestamptz,
  refund_reason text,
  refunding_at timestamptz,
  refunded_at timestamptz,
  refund_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.paypal_orders is
  'PayPal orders opened for sign-ups, one per order id. Service role only.';

create index paypal_orders_registration_idx
  on public.paypal_orders (registration_id);
create index paypal_orders_runner_event_idx
  on public.paypal_orders (runner_id, event_id);
-- What the sweep looks at.
create index paypal_orders_open_idx
  on public.paypal_orders (created_at)
  where status in ('capturing', 'pending')
     or (status = 'completed' and settled_at is null)
     or (refund_reason is not null and refunded_at is null);

alter table public.paypal_orders enable row level security;
revoke all on public.paypal_orders from anon, authenticated;

-- The same stamp the ATH Móvil payments table uses.
create trigger paypal_orders_touch
  before update on public.paypal_orders
  for each row execute function public.touch_ath_movil_button_payment();

-- 2 ---------------------------------------------------------------------------

alter table public.registrations
  add column paypal_order_id text;

comment on column public.registrations.paypal_order_id is
  'The PayPal order that confirmed the sign-up; null for a card or ATH Móvil. Its capture id is payment_reference.';

grant select (paypal_order_id) on public.registrations to authenticated;

create function public.confirm_paypal_payment(p_order_id text)
returns public.registrations
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'America/Puerto_Rico')::date;
  pay public.paypal_orders;
  reg public.registrations;
  ev public.events;
  first_bib integer;
begin
  select * into pay from public.paypal_orders where order_id = p_order_id;
  if pay.order_id is null or pay.registration_id is null then
    raise exception 'registrationMissing' using errcode = 'P0001';
  end if;
  if pay.status <> 'completed' then
    raise exception 'paymentIncomplete' using errcode = 'P0001';
  end if;

  select * into reg from public.registrations where id = pay.registration_id;
  if reg.id is null then
    raise exception 'registrationMissing' using errcode = 'P0001';
  end if;

  select * into ev from public.events where id = reg.event_id for update;
  -- Re-read under the lock: another confirmation may have just landed.
  select * into reg from public.registrations where id = pay.registration_id;

  if ev.id is null or reg.id is null then
    raise exception 'registrationMissing' using errcode = 'P0001';
  end if;

  if reg.status in ('confirmed', 'cancelled') then
    return reg;
  end if;

  -- The same checks `confirm_registration_payment()` makes.
  if ev.status <> 'published' then
    raise exception 'eventUnavailable' using errcode = 'P0001';
  end if;

  if today > ev.registration_closes
     or (ev.registration_opens is not null and today < ev.registration_opens)
  then
    raise exception 'registrationClosed' using errcode = 'P0001';
  end if;

  -- The runner sent an ATH Móvil payment by hand as well, waiting for a person.
  if reg.payment_submitted_at is not null then
    raise exception 'paymentUnderReview' using errcode = 'P0001';
  end if;

  -- Repriced since the order was opened, or PayPal took a different sum.
  if round(reg.amount * 100) <> round(pay.amount * 100)
     or round(coalesce(pay.paid_total, -1) * 100) <> round(pay.amount * 100)
  then
    raise exception 'amountMismatch' using errcode = 'P0001';
  end if;

  if reg.hold_expires_at is null or reg.hold_expires_at <= now() then
    if not public.order_fits(reg.id) then
      raise exception 'soldOut' using errcode = 'P0001';
    end if;
  end if;

  -- Bibs in a row: the adult's, if racing, then each child's as listed.
  first_bib := public.next_bib(reg.event_id);

  update public.registrations set
    status = 'confirmed',
    bib = case when racing then first_bib end,
    payment_method = 'paypal',
    payment_reference = pay.capture_id,
    paypal_order_id = pay.order_id,
    paid_at = now(),
    hold_expires_at = null
  where id = reg.id
  returning * into reg;

  update public.registration_children c set bib = n.bib
  from (
    select k.id,
      first_bib + reg.racing::integer - 1
        + row_number() over (order by k.position) as bib
    from public.registration_children k
    where k.registration_id = reg.id and k.cancelled_at is null
  ) n
  where c.id = n.id;

  update public.paypal_orders
  set settled_at = now()
  where order_id = pay.order_id;

  return reg;
end;
$$;

comment on function public.confirm_paypal_payment(text) is
  'Confirm the sign-up a completed PayPal order paid for. Server only.';

revoke execute on function public.confirm_paypal_payment(text)
  from public, anon, authenticated;
grant execute on function public.confirm_paypal_payment(text) to service_role;

-- 3 ---------------------------------------------------------------------------

create function public.cancel_unpaid_paypal_registration(p_capture_id text)
returns public.registrations
language plpgsql
security definer
set search_path = ''
as $$
declare
  reg public.registrations;
begin
  select * into reg from public.registrations
  where payment_reference = p_capture_id
    and payment_method = 'paypal'
    and status = 'confirmed';
  if reg.id is null then
    return null;
  end if;

  -- The lock sign-ups, reviews and removals take: event, then sign-up.
  perform 1 from public.events where id = reg.event_id for update;
  select * into reg from public.registrations where id = reg.id for update;

  if reg.status <> 'confirmed'
     or exists (
       select 1 from public.race_results r
       where r.registration_id = reg.id and r.status in ('accepted', 'disqualified')
     )
  then
    return null;
  end if;

  update public.registrations set
    status = 'cancelled',
    cancelled_at = now(),
    hold_expires_at = null
  where id = reg.id
  returning * into reg;

  delete from public.race_results where registration_id = reg.id;

  return reg;
end;
$$;

comment on function public.cancel_unpaid_paypal_registration(text) is
  'Cancel the sign-up a PayPal capture confirmed, once the money went back. Server only.';

revoke execute on function public.cancel_unpaid_paypal_registration(text)
  from public, anon, authenticated;
grant execute on function public.cancel_unpaid_paypal_registration(text) to service_role;

-- 4 ---------------------------------------------------------------------------

drop function if exists public.admin_payment_kpis(
  text, public.payment_method, date, date
);

create function public.admin_payment_kpis(
  p_query text default null,
  p_method public.payment_method default null,
  p_from date default null,
  p_to date default null
)
returns table (
  payments bigint,
  gross numeric,
  refunded numeric,
  refunds bigint,
  disputes_lost numeric,
  disputes_open numeric,
  disputes_open_count bigint,
  net numeric,
  service_fees numeric,
  sales_tax numeric,
  donations numeric,
  card_gross numeric,
  card_count bigint,
  ath_gross numeric,
  ath_count bigint,
  paypal_gross numeric,
  paypal_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'notAllowed' using errcode = 'P0001';
  end if;

  return query
  with m as (
    select
      r.*,
      r.dispute_status is not distinct from 'lost' as lost,
      r.dispute_status is not null
        and r.dispute_status not in ('won', 'lost', 'warning_closed') as open,
      r.amount_refunded < r.amount and r.dispute_status is distinct from 'lost' as kept
    from public.admin_payment_matches(p_query, p_method, p_from, p_to) r
  )
  select
    count(*),
    coalesce(sum(m.amount), 0),
    coalesce(sum(m.amount_refunded), 0),
    count(*) filter (where m.amount_refunded > 0),
    coalesce(sum(m.amount - m.amount_refunded) filter (where m.lost), 0),
    coalesce(sum(m.amount - m.amount_refunded) filter (where m.open), 0),
    count(*) filter (where m.open),
    coalesce(sum(m.amount - m.amount_refunded) filter (where not m.lost), 0),
    coalesce(sum(m.service_fee) filter (where m.kept), 0),
    coalesce(sum(m.sales_tax) filter (where m.kept), 0),
    coalesce(sum(m.donation) filter (where m.kept), 0),
    coalesce(sum(m.amount) filter (where m.payment_method = 'stripe'), 0),
    count(*) filter (where m.payment_method = 'stripe'),
    coalesce(sum(m.amount) filter (where m.payment_method = 'ath_movil'), 0),
    count(*) filter (where m.payment_method = 'ath_movil'),
    coalesce(sum(m.amount) filter (where m.payment_method = 'paypal'), 0),
    count(*) filter (where m.payment_method = 'paypal')
  from m;
end;
$$;

revoke execute on function public.admin_payment_kpis(
  text, public.payment_method, date, date
) from public, anon;
grant execute on function public.admin_payment_kpis(
  text, public.payment_method, date, date
) to authenticated;

-- 5 ---------------------------------------------------------------------------

comment on column public.events.accepts_card_payments is
  'Whether runners may pay online into the platform''s accounts: a card through Stripe, or PayPal. Off leaves ATH Móvil only.';

select cron.schedule(
  'paypal-sweep',
  '* * * * *',
  $$select public.call_cron_route('/api/cron/paypal-sweep')
    where exists (
      select 1 from public.paypal_orders
      where status in ('capturing', 'pending')
         or (status = 'completed' and settled_at is null)
         or (refund_reason is not null and refunded_at is null)
    )$$
);
