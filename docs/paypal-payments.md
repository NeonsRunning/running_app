# PayPal payments: testing and going live

PayPal checkout is built and tested against mocks and the local database. It
has not yet talked to PayPal. Unlike ATH Móvil, PayPal has a full **sandbox**
with fake buyer and business accounts, so all of the below can be tried
without real money before switching to live.

How it works is in the README (*PayPal payments*) and at the top of
`lib/paypal/payments.ts`.

## 1. Sandbox setup

- [ ] A PayPal **Business** account (the platform's), logged in at
      developer.paypal.com.
- [ ] **Apps & Credentials → Sandbox → Create App** (type *Merchant*). Copy
      the client id and secret into `.env.local` as `PAYPAL_CLIENT_ID` and
      `PAYPAL_CLIENT_SECRET`, with `PAYPAL_ENVIRONMENT=sandbox`. PayPal
      stays off until `PAYPAL_WEBHOOK_ID` is set too (step 2).
- [ ] **Sandbox → Accounts**: note the default *Personal* account's email
      and password; it is the test buyer.
- [ ] `supabase db push` applies `20261224120000_paypal_payment_method.sql`
      and `20261224120100_paypal_payments.sql` (table, functions, the
      `paypal-sweep` pg_cron job).

## 2. Webhook

PayPal needs a public HTTPS URL, so this is done on a preview or production
deployment (or through a tunnel such as `ngrok` to `localhost:3000`).

- [ ] In the app: **Webhooks → Add Webhook**, URL
      `https://<host>/api/paypal/webhook`, with these events:
      `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`,
      `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`,
      `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`,
      `CUSTOMER.DISPUTE.CREATED`, `CUSTOMER.DISPUTE.UPDATED`,
      `CUSTOMER.DISPUTE.RESOLVED`.
- [ ] Copy the webhook's id into `PAYPAL_WEBHOOK_ID`.
- [ ] **Webhooks simulator** can't be used to check delivery: its events
      fail signature verification by design. Use a real sandbox payment.

PayPal is offered only once all four variables are set, so it switches on
the moment this last one is in place (after a redeploy, for a hosted app).

## 3. Sandbox runs

On a published test event with **Accept card and PayPal payments** on:

- [ ] Sign up, choose **PayPal**, click the PayPal button, log in as the
      sandbox buyer, approve → the page shows the confirmation and bib.
      `select status, capture_id, paid_total, settled_at from paypal_orders
      order by created_at desc limit 1;` → `completed`, a capture id, settled.
      The registration has `payment_method = 'paypal'` and the capture id as
      `payment_reference`; the confirmation email says *Total paid (PayPal)*.
- [ ] **Close PayPal's window** without approving → nothing charged; the
      button works again.
- [ ] **Approve, then close the tab** before the page finishes → confirmed
      by the webhook (`CHECKOUT.ORDER.APPROVED`), or on reopening the
      register page.
- [ ] **Already paid**: open PayPal in one tab, pay by card in another, then
      approve PayPal → the order is voided, nothing charged.
- [ ] **Refund in PayPal**: refund a test payment in full from the sandbox
      business account → the registration shows it refunded and cancelled
      (`amount_refunded`, `status = 'cancelled'`).
- [ ] **Declined card**: in the sandbox buyer's wallet, add a card using
      PayPal's *negative testing* numbers, pay with it → *PayPal declined the
      payment*, nothing charged.
- [ ] **Organizer switch off**: turn off *Accept card and PayPal payments*
      → PayPal is no longer offered on new checkouts.

## 4. Going live

- [ ] **Apps & Credentials → Live → Create App**; put its client id and
      secret in the production host's secrets with
      `PAYPAL_ENVIRONMENT=live`. Never in a file: a live environment outside a
      production build switches PayPal off.
- [ ] Register the same webhook in the **live** app and set its id as
      `PAYPAL_WEBHOOK_ID` in production.
- [ ] One real $1 payment, then refund it from PayPal.

## Watching it

- `CRITICAL PAYPAL_REFUND_FAILED` — a runner is owed money; the sweep
  retries each minute. Refund by hand in PayPal if it keeps failing, then set
  `refunded_at` on the `paypal_orders` row.
- `CRITICAL PAYPAL_PAYMENT_DISPUTED` — answer it in PayPal's Resolution
  Center before its deadline.

## Not included

- **Venmo.** PayPal's SDK can show a Venmo button beside PayPal's (US buyers
  only). It would need `"venmo-payments"` in `components/register/paypal-payment.tsx`
  and a check that orders opened with `payment_source.paypal` accept it.
- **Paying organizers through PayPal** (multiparty / marketplace). Money goes
  to the platform's account; payouts to organizers stay as they are today.
