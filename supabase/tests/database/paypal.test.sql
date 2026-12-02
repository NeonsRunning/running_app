-- PayPal: who can see the orders, what confirm_paypal_payment() does with a
-- completed one, what cancel_unpaid_paypal_registration() takes back, and
-- the admin figures by method.
begin;
create extension if not exists pgtap with schema extensions;
-- Fixtures, kept inline so the file runs on its own.
--
-- People, by the last digit of their id:
--   1  organizer Olga — owns the race
--   2  runner Rosa — holds sign-up b1
--   3  runner Raúl — holds sign-up b2, already sent an ATH Móvil payment by hand
--   4  runner Rita — sign-up b3, already confirmed by a card
--   5  admin Ada
--
-- Orders o1 (b1, completed), o2 (b2, completed), o3 (b3, completed),
-- o4 (b1, only created).

create schema if not exists tests;

create or replace function tests.act_as(uid uuid)
returns void
language sql
as $$
  select set_config(
    'request.jwt.claims',
    json_build_object('sub', uid, 'role', 'authenticated')::text,
    true
  );
$$;

grant usage on schema tests to anon, authenticated;
grant execute on function tests.act_as(uuid) to authenticated;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'olga@example.com'),
  ('00000000-0000-4000-8000-000000000002', 'rosa@example.com'),
  ('00000000-0000-4000-8000-000000000003', 'raul@example.com'),
  ('00000000-0000-4000-8000-000000000004', 'rita@example.com'),
  ('00000000-0000-4000-8000-000000000005', 'ada@example.com');

update public.profiles set account_type = 'organizer'
where id = '00000000-0000-4000-8000-000000000001';
insert into public.platform_admins (user_id) values ('00000000-0000-4000-8000-000000000005');

insert into public.events (
  id, organizer_id, slug, status, published_at, name, type,
  event_date, start_time, registration_closes, venue, city
) values (
  '00000000-0000-4000-9000-0000000000e1',
  '00000000-0000-4000-8000-000000000001',
  'paypal-test', 'published', now(), 'PayPal 10K', 'Road Race',
  current_date + 30, '18:00', current_date + 20, 'Paseo Caribe', 'San Juan'
);

insert into public.event_categories (id, event_id, distance, distance_km, price, capacity, start_time)
values ('00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-9000-0000000000e1', '10K', 10, 30, 10, '18:00');

insert into public.registrations (
  id, event_id, category_id, runner_id, status, bib,
  first_name, last_name, email, phone, birth_date, gender,
  emergency_contact_name, emergency_contact_phone, amount,
  hold_expires_at, payment_method, payment_intent_id, payment_reference,
  payment_submitted_at, paid_at
) values
  (
    '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000002',
    'pending', null, 'Rosa', 'Ortiz', 'rosa@example.com', '787-555-0102', '1990-01-01', 'f',
    'Ana Ortiz', '787-555-0199', 35, now() + interval '20 minutes',
    -- A card payment was opened beside it, and never paid.
    null, 'pi_open', null, null, null
  ),
  (
    '00000000-0000-4000-9000-0000000000b2', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000003',
    'pending', null, 'Raúl', 'Vega', 'raul@example.com', '787-555-0103', '1990-01-01', 'm',
    'Ana Vega', '787-555-0199', 35, 'infinity',
    'ath_movil', null, 'TYPED-123', now(), null
  ),
  (
    '00000000-0000-4000-9000-0000000000b3', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000004',
    'confirmed', 1001, 'Rita', 'Cruz', 'rita@example.com', '787-555-0104', '1990-01-01', 'f',
    'Ana Cruz', '787-555-0199', 35, null,
    'stripe', 'pi_paid', null, null, now()
  );

insert into public.paypal_orders (
  order_id, registration_id, event_id, runner_id, amount, status, capture_id, paid_total
) values
  ('O1', '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000002', 35, 'completed', 'CAP1', 35),
  ('O2', '00000000-0000-4000-9000-0000000000b2', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000003', 35, 'completed', 'CAP2', 35),
  ('O3', '00000000-0000-4000-9000-0000000000b3', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000004', 35, 'completed', 'CAP3', 35),
  ('O4', '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000002', 35, 'created', null, null);
-- End of fixtures.

select plan(16);

-- Only the service role sees orders ------------------------------------------

select tests.act_as('00000000-0000-4000-8000-000000000005');
set local role authenticated;

select throws_ok(
  $$ select order_id from public.paypal_orders $$,
  '42501', null, 'not even a platform admin reads PayPal orders from the browser'
);
select throws_ok(
  $$ select public.confirm_paypal_payment('O1') $$,
  '42501', null, 'only the server confirms a PayPal payment'
);
select throws_ok(
  $$ select public.cancel_unpaid_paypal_registration('CAP1') $$,
  '42501', null, 'only the server cancels a sign-up PayPal took back'
);

reset role;
select tests.act_as('00000000-0000-4000-8000-000000000002');
set local role authenticated;
select lives_ok(
  $$ select paypal_order_id from public.registrations
     where id = '00000000-0000-4000-9000-0000000000b1' $$,
  'a runner reads which PayPal order paid for their own sign-up'
);
reset role;

-- Confirming --------------------------------------------------------------------

select throws_ok(
  $$ select public.confirm_paypal_payment('O4') $$,
  'P0001', 'paymentIncomplete', 'an order not yet captured confirms nothing'
);

select is(
  (select status::text from public.confirm_paypal_payment('O1')),
  'confirmed', 'a completed order confirms its sign-up'
);

select results_eq(
  $$ select payment_method::text, payment_reference, paypal_order_id, bib is not null
     from public.registrations where id = '00000000-0000-4000-9000-0000000000b1' $$,
  $$ values ('paypal', 'CAP1', 'O1', true) $$,
  'recorded as PayPal, with the capture as its reference, the order and a bib'
);

select isnt(
  (select settled_at from public.paypal_orders where order_id = 'O1'),
  null, 'the order is marked settled'
);

select is(
  (select paypal_order_id from public.confirm_paypal_payment('O1')),
  'O1', 'confirming again returns the same sign-up, unchanged'
);

select throws_ok(
  $$ select public.confirm_paypal_payment('O2') $$,
  'P0001', 'paymentUnderReview',
  'a sign-up already sent by hand is not confirmed by a PayPal payment'
);

select is(
  (select paypal_order_id from public.confirm_paypal_payment('O3')),
  null, 'a sign-up confirmed by a card comes back as it is: O3 is a duplicate'
);

update public.paypal_orders set paid_total = 30 where order_id = 'O2';
update public.registrations set payment_submitted_at = null, hold_expires_at = now() + interval '5 minutes'
where id = '00000000-0000-4000-9000-0000000000b2';
select throws_ok(
  $$ select public.confirm_paypal_payment('O2') $$,
  'P0001', 'amountMismatch', 'an order captured for a different sum is refused'
);

-- The card payment left open on b1 does not count as what confirmed it: the
-- card webhook's cancel only touches sign-ups confirmed by card.
select is(
  (select id from public.cancel_unpaid_registration('pi_open')),
  null, 'a stale card payment on a PayPal sign-up cancels nothing'
);

-- Admin figures count PayPal ---------------------------------------------------

select tests.act_as('00000000-0000-4000-8000-000000000005');
set local role authenticated;
select results_eq(
  $$ select paypal_gross, paypal_count, card_gross, card_count from public.admin_payment_kpis() $$,
  $$ values (35::numeric, 1::bigint, 35::numeric, 1::bigint) $$,
  'the admin figures split PayPal from cards'
);
reset role;

-- Taken back --------------------------------------------------------------------

select is(
  (select status::text from public.cancel_unpaid_paypal_registration('CAP1')),
  'cancelled', 'a PayPal sign-up refunded in full or lost to a dispute is cancelled'
);
select is(
  (select id from public.cancel_unpaid_paypal_registration('CAP3')),
  null, 'a capture that confirmed nothing cancels nothing'
);

select * from finish();
rollback;
