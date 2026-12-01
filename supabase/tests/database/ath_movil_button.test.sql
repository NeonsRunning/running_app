-- The ATH Móvil Payment Button: who can see the keys and payments,
-- what keeps `button_enabled` honest, and what
-- confirm_ath_movil_button_payment() does with a completed payment.
begin;
create extension if not exists pgtap with schema extensions;
-- Fixtures, kept inline so the file runs on its own.
--
-- People, by the last digit of their id:
--   1  organizer Olga — owns the race
--   2  runner Rosa — holds sign-up b1
--   3  runner Raúl — holds sign-up b2, already sent a payment by hand
--   4  runner Rita — sign-up b3, already confirmed by another payment
--   5  admin Ada
--
-- ATH Móvil account a1, with keys; race e1 pays into it.
-- Payments p1 (b1, completed), p2 (b2, completed), p3 (b3, completed),
-- p4 (b1, still open).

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

insert into public.ath_movil_accounts (id, label, path, active) values
  ('00000000-0000-4000-9000-0000000000a1', 'NEONS RUNNING', '/NeonsButtonTest', true);

insert into public.events (
  id, organizer_id, slug, status, published_at, name, type,
  event_date, start_time, registration_closes, venue, city, ath_movil_account_id
) values (
  '00000000-0000-4000-9000-0000000000e1',
  '00000000-0000-4000-8000-000000000001',
  'button-test', 'published', now(), 'Button 10K', 'Road Race',
  current_date + 30, '18:00', current_date + 20, 'Paseo Caribe', 'San Juan',
  '00000000-0000-4000-9000-0000000000a1'
);

insert into public.event_categories (id, event_id, distance, distance_km, price, capacity, start_time)
values ('00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-9000-0000000000e1', '10K', 10, 30, 10, '18:00');

insert into public.registrations (
  id, event_id, category_id, runner_id, status, bib,
  first_name, last_name, email, phone, birth_date, gender,
  emergency_contact_name, emergency_contact_phone, amount,
  hold_expires_at, payment_method, payment_reference, payment_submitted_at,
  ath_movil_account_id, paid_at
) values
  (
    '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000002',
    'pending', null, 'Rosa', 'Ortiz', 'rosa@example.com', '787-555-0102', '1990-01-01', 'f',
    'Ana Ortiz', '787-555-0199', 35, now() + interval '20 minutes',
    null, null, null, null, null
  ),
  (
    '00000000-0000-4000-9000-0000000000b2', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000003',
    'pending', null, 'Raúl', 'Vega', 'raul@example.com', '787-555-0103', '1990-01-01', 'm',
    'Ana Vega', '787-555-0199', 35, 'infinity',
    'ath_movil', 'TYPED-123', now(), '00000000-0000-4000-9000-0000000000a1', null
  ),
  (
    '00000000-0000-4000-9000-0000000000b3', '00000000-0000-4000-9000-0000000000e1',
    '00000000-0000-4000-9000-0000000000c1', '00000000-0000-4000-8000-000000000004',
    'confirmed', 1001, 'Rita', 'Cruz', 'rita@example.com', '787-555-0104', '1990-01-01', 'f',
    'Ana Cruz', '787-555-0199', 35, null,
    'stripe', null, null, null, now()
  );

insert into public.ath_movil_button_payments (
  ecommerce_id, registration_id, event_id, runner_id, account_id, amount,
  auth_token, status, expires_at, reference_number, paid_total
) values
  ('p1', '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-9000-0000000000a1', 35,
   'jwt', 'completed', now() + interval '10 minutes',
   '215070443-402894c185ab1be40185acfe61c2000b', 35),
  ('p2', '00000000-0000-4000-9000-0000000000b2', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-9000-0000000000a1', 35,
   'jwt', 'completed', now() + interval '10 minutes', 'REF-P2', 35),
  ('p3', '00000000-0000-4000-9000-0000000000b3', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000004', '00000000-0000-4000-9000-0000000000a1', 35,
   'jwt', 'completed', now() + interval '10 minutes', 'REF-P3', 35),
  ('p4', '00000000-0000-4000-9000-0000000000b1', '00000000-0000-4000-9000-0000000000e1',
   '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-9000-0000000000a1', 35,
   'jwt', 'open', now() + interval '10 minutes', null, null);
-- End of fixtures.

select plan(19);

-- button_enabled follows the keys ------------------------------------------

select is(
  (select button_enabled from public.ath_movil_accounts where id = '00000000-0000-4000-9000-0000000000a1'),
  false, 'an account starts without the Payment Button'
);

insert into public.ath_movil_account_keys (account_id, public_token, private_token)
values ('00000000-0000-4000-9000-0000000000a1', 'pub-token', 'priv-token');

select is(
  (select button_enabled from public.ath_movil_accounts where id = '00000000-0000-4000-9000-0000000000a1'),
  true, 'saving keys turns the Payment Button on'
);

-- Only the service role sees keys and payments --------------------------------

select tests.act_as('00000000-0000-4000-8000-000000000005');
set local role authenticated;

select throws_ok(
  $$ select private_token from public.ath_movil_account_keys $$,
  '42501', null, 'not even a platform admin reads the keys from the browser'
);
select throws_ok(
  $$ select auth_token from public.ath_movil_button_payments $$,
  '42501', null, 'nor the payments'
);
select throws_ok(
  $$ update public.ath_movil_accounts set button_enabled = true $$,
  '42501', null, 'an admin cannot switch the Payment Button on without keys'
);
select lives_ok(
  $$ update public.ath_movil_accounts set label = 'NEONS RUNNING PR'
     where id = '00000000-0000-4000-9000-0000000000a1' $$,
  'an admin still edits the columns the accounts page writes'
);
select throws_ok(
  $$ select public.confirm_ath_movil_button_payment('p1') $$,
  '42501', null, 'only the server confirms a payment'
);

reset role;
select tests.act_as('00000000-0000-4000-8000-000000000002');
set local role authenticated;

select is(
  (select button_enabled from public.ath_movil_accounts where id = '00000000-0000-4000-9000-0000000000a1'),
  true, 'a runner sees whether the account takes the Payment Button'
);

reset role;
set local role anon;
select is(
  (select button_enabled from public.ath_movil_accounts where id = '00000000-0000-4000-9000-0000000000a1'),
  true, 'and so does a visitor'
);

reset role;

-- Confirming --------------------------------------------------------------------

select throws_ok(
  $$ select public.confirm_ath_movil_button_payment('p4') $$,
  'P0001', 'paymentIncomplete', 'an open payment confirms nothing'
);

select is(
  (select status::text from public.confirm_ath_movil_button_payment('p1')),
  'confirmed', 'a completed payment confirms its sign-up'
);

select results_eq(
  $$ select payment_method::text, payment_reference, ath_movil_ecommerce_id,
            ath_movil_account_id, payment_submitted_at is null, bib is not null
     from public.registrations where id = '00000000-0000-4000-9000-0000000000b1' $$,
  $$ values ('ath_movil', '215070443-402894c185ab1be40185acfe61c2000b', 'p1',
             '00000000-0000-4000-9000-0000000000a1'::uuid, true, true) $$,
  'recorded as ATH Móvil, with its long reference, the payment and a bib, and no review'
);

select isnt(
  (select settled_at from public.ath_movil_button_payments where ecommerce_id = 'p1'),
  null, 'the payment is marked settled'
);

select is(
  (select ath_movil_ecommerce_id from public.confirm_ath_movil_button_payment('p1')),
  'p1', 'confirming again returns the same sign-up, unchanged'
);

select throws_ok(
  $$ select public.confirm_ath_movil_button_payment('p2') $$,
  'P0001', 'paymentUnderReview',
  'a sign-up already sent by hand is not confirmed by a second payment'
);

select is(
  (select ath_movil_ecommerce_id from public.confirm_ath_movil_button_payment('p3')),
  null, 'a sign-up confirmed by a card comes back as it is: p3 is a duplicate'
);

update public.ath_movil_button_payments set paid_total = 30 where ecommerce_id = 'p2';
update public.registrations set payment_submitted_at = null, hold_expires_at = now() + interval '5 minutes'
where id = '00000000-0000-4000-9000-0000000000b2';
select throws_ok(
  $$ select public.confirm_ath_movil_button_payment('p2') $$,
  'P0001', 'amountMismatch', 'a payment for a different sum is refused'
);

-- The typed-reference check still holds what runners type to 40, and sees
-- the Payment Button's references.
select tests.act_as('00000000-0000-4000-8000-000000000003');
set local role authenticated;
select throws_ok(
  $$ select public.submit_ath_movil_payment(
       '00000000-0000-4000-9000-0000000000b2',
       '215070443-402894c185ab1be40185acfe61c2000b') $$,
  'P0001', 'referenceInvalid', 'a typed reference over 40 characters is refused'
);
reset role;

-- Keys gone, Payment Button off.
delete from public.ath_movil_account_keys;
select is(
  (select button_enabled from public.ath_movil_accounts where id = '00000000-0000-4000-9000-0000000000a1'),
  false, 'removing the keys turns the Payment Button off'
);

select * from finish();
rollback;
