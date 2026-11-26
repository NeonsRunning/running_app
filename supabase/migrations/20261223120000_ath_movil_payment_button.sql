-- ---------------------------------------------------------------------------
-- ATH Móvil Payment Button: paying ATH Móvil without a review
--
-- Until now an ATH Móvil payment was sent by hand and checked by a person
-- (20261026120000_ath_movil_payments.sql). With an account's API keys on file
-- the payment step asks ATH Móvil itself for the money instead, through
-- Evertec's Payment Button API (github.com/evertec/ATHM-Payment-Button-API):
-- the runner approves it in their app and the sign-up is confirmed as soon as
-- ATH Móvil says it is paid. The hand-sent flow stays, unchanged, for
-- accounts without keys and as the runner's fallback when the automatic
-- payment fails. lib/ath-movil/button/ is the app side.
--
-- 1. `ath_movil_account_keys` holds each account's public and private token,
--    from the ATH Business app's settings. The private token can refund, so
--    the table has no grants and no policies: only the service role, on the
--    server, reads or writes it.
--
-- 2. `ath_movil_accounts.button_enabled` says whether an account has keys —
--    what the payment step needs to know, without the keys themselves. A
--    trigger on the keys table keeps it true exactly while a row exists, and
--    admins can no longer write the accounts table's columns wholesale, so
--    nothing else can set it.
--
-- 3. `ath_movil_button_payments` is one row per payment opened with
--    ATH Móvil (its `ecommerceId`), whatever became of it: open, approved by
--    the runner (`confirm`), being authorized, completed, cancelled, expired
--    or failed. `auth_token` is the token ATH Móvil returned for completing
--    it. Service role only, like the keys.
--
--    A completed payment that cannot become a sign-up is refunded through
--    the API: `refund_reason` is set first, `refunded_at` once ATH Móvil took
--    the refund, and `refunding_at` claims the attempt so two callers do not
--    refund twice. A row with a reason and no `refunded_at` is retried.
--
-- 4. `confirm_ath_movil_button_payment()` turns a completed payment into a
--    confirmed sign-up, with the checks `confirm_registration_payment()`
--    makes for a card. It is idempotent, as that one is: a sign-up already
--    confirmed or cancelled comes back unchanged, and the caller compares
--    its `ath_movil_ecommerce_id` with the payment's to tell a duplicate.
--
--    The sign-up is recorded as `payment_method = 'ath_movil'`, so reports,
--    the organizer's lists and payouts treat it as the ATH Móvil money it
--    is. `payment_reference` is ATH Móvil's reference number, longer than a
--    typed one, hence the wider check; a runner who later types the same
--    reference into the hand-sent flow is refused it as already used.
--    `payment_submitted_at` stays null: nobody needs to review it.
--
-- 5. pg_cron runs /api/cron/ath-movil-sweep every minute while a payment is
--    open or a refund is owed. A runner who approves in their app and closes
--    the tab is confirmed by the sweep: ATH Móvil only completes a payment
--    once we authorize it, and its webhook only reports completed ones.
-- ---------------------------------------------------------------------------

-- 1 ---------------------------------------------------------------------------

create table public.ath_movil_account_keys (
  account_id uuid primary key
    references public.ath_movil_accounts (id) on delete cascade,
  public_token text not null check (char_length(public_token) between 1 and 200),
  private_token text not null check (char_length(private_token) between 1 and 200),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.ath_movil_account_keys is
  'Payment Button API keys of an ATH Móvil Business account. Service role only: the private token can refund.';

alter table public.ath_movil_account_keys enable row level security;
revoke all on public.ath_movil_account_keys from anon, authenticated;

-- 2 ---------------------------------------------------------------------------

alter table public.ath_movil_accounts
  add column button_enabled boolean not null default false;

comment on column public.ath_movil_accounts.button_enabled is
  'Whether the account has Payment Button keys on file: runners are then asked for the money through ATH Móvil. Kept by a trigger on ath_movil_account_keys.';

create function public.sync_ath_movil_button_enabled()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ath_movil_accounts
  set button_enabled = (tg_op <> 'DELETE')
  where id = coalesce(new.account_id, old.account_id);
  return null;
end;
$$;

revoke execute on function public.sync_ath_movil_button_enabled()
  from public, anon, authenticated;

create trigger ath_movil_account_keys_button_enabled
  after insert or delete on public.ath_movil_account_keys
  for each row execute function public.sync_ath_movil_button_enabled();

-- Admins wrote every column; now only the ones the admin page edits.
revoke insert, update on public.ath_movil_accounts from authenticated;
grant insert (label, path, qr_path, active, owner_id)
  on public.ath_movil_accounts to authenticated;
grant update (label, path, qr_path, active, owner_id)
  on public.ath_movil_accounts to authenticated;

-- Anonymous visitors read named columns since 20261127120000_audit_hardening.
grant select (button_enabled) on public.ath_movil_accounts to anon;

-- 3 ---------------------------------------------------------------------------

create table public.ath_movil_button_payments (
  ecommerce_id text primary key check (char_length(ecommerce_id) between 1 and 100),
  registration_id uuid references public.registrations (id) on delete set null,
  -- Kept for the refund email when the sign-up is gone.
  event_id uuid references public.events (id) on delete set null,
  runner_id uuid references auth.users (id) on delete set null,
  email text,
  account_id uuid not null references public.ath_movil_accounts (id) on delete restrict,
  amount numeric(10, 2) not null check (amount > 0),
  auth_token text not null,
  status text not null default 'open' check (
    status in ('open', 'confirm', 'authorizing', 'completed', 'cancelled', 'expired', 'failed')
  ),
  -- When ATH Móvil stops taking the runner's approval.
  expires_at timestamptz not null,
  authorizing_at timestamptz,
  -- Filled in once completed: what ATH Móvil says was paid.
  reference_number text,
  paid_total numeric(10, 2),
  completed_at timestamptz,
  -- When it confirmed its sign-up, or was found to be a duplicate.
  settled_at timestamptz,
  refund_reason text,
  refunding_at timestamptz,
  refunded_at timestamptz,
  refund_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.ath_movil_button_payments is
  'Payments opened with the ATH Móvil Payment Button, one per ecommerceId. Service role only.';

create index ath_movil_button_payments_registration_idx
  on public.ath_movil_button_payments (registration_id);
-- What the sweep looks at: payments still in flight, refunds still owed.
create index ath_movil_button_payments_open_idx
  on public.ath_movil_button_payments (created_at)
  where status in ('open', 'confirm', 'authorizing')
     or (status = 'completed' and settled_at is null)
     or (refund_reason is not null and refunded_at is null);

alter table public.ath_movil_button_payments enable row level security;
revoke all on public.ath_movil_button_payments from anon, authenticated;

create function public.touch_ath_movil_button_payment()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.touch_ath_movil_button_payment()
  from public, anon, authenticated;

create trigger ath_movil_button_payments_touch
  before update on public.ath_movil_button_payments
  for each row execute function public.touch_ath_movil_button_payment();

-- 4 ---------------------------------------------------------------------------

alter table public.registrations
  add column ath_movil_ecommerce_id text;

comment on column public.registrations.ath_movil_ecommerce_id is
  'The ATH Móvil Payment Button payment that confirmed the sign-up; null for a card or a hand-sent ATH Móvil payment.';

grant select (ath_movil_ecommerce_id) on public.registrations to authenticated;

-- ATH Móvil's reference numbers run past 40 characters. What a runner types
-- is still held to 40 by submit_ath_movil_payment().
alter table public.registrations
  drop constraint registrations_payment_reference_check;
alter table public.registrations
  add constraint registrations_payment_reference_check
    check (char_length(payment_reference) between 1 and 100);

create function public.confirm_ath_movil_button_payment(p_ecommerce_id text)
returns public.registrations
language plpgsql
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'America/Puerto_Rico')::date;
  pay public.ath_movil_button_payments;
  reg public.registrations;
  ev public.events;
  first_bib integer;
begin
  select * into pay from public.ath_movil_button_payments
  where ecommerce_id = p_ecommerce_id;
  if pay.ecommerce_id is null or pay.registration_id is null then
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

  -- The runner sent one by hand as well, and it is waiting for a person.
  if reg.payment_submitted_at is not null then
    raise exception 'paymentUnderReview' using errcode = 'P0001';
  end if;

  -- Repriced since the payment was opened, or ATH Móvil took a different sum.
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
    payment_method = 'ath_movil',
    payment_reference = left(pay.reference_number, 100),
    ath_movil_account_id = pay.account_id,
    ath_movil_ecommerce_id = pay.ecommerce_id,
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

  update public.ath_movil_button_payments
  set settled_at = now()
  where ecommerce_id = pay.ecommerce_id;

  return reg;
end;
$$;

comment on function public.confirm_ath_movil_button_payment(text) is
  'Confirm the sign-up a completed ATH Móvil Payment Button payment paid for. Server only.';

revoke execute on function public.confirm_ath_movil_button_payment(text)
  from public, anon, authenticated;
grant execute on function public.confirm_ath_movil_button_payment(text) to service_role;

-- 5 ---------------------------------------------------------------------------

select cron.schedule(
  'ath-movil-sweep',
  '* * * * *',
  $$select public.call_cron_route('/api/cron/ath-movil-sweep')
    where exists (
      select 1 from public.ath_movil_button_payments
      where status in ('open', 'confirm', 'authorizing')
         or (status = 'completed' and settled_at is null)
         or (refund_reason is not null and refunded_at is null)
    )$$
);
