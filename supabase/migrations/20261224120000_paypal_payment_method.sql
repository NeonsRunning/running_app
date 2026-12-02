-- ---------------------------------------------------------------------------
-- PayPal: a third way to pay
--
-- Only the enum value, on its own: Postgres will not use a value added to an
-- enum in the same transaction that added it, and the next migration
-- (20261224120100_paypal_payments.sql) does.
-- ---------------------------------------------------------------------------

alter type public.payment_method add value if not exists 'paypal';
