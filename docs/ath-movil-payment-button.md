# ATH Móvil Payment Button: going live

The automatic ATH Móvil flow is built and tested against mocks and the local
database, but it has never talked to ATH Móvil: Evertec has **no test
environment**, and every call is against production with real money. This is
the checklist for the first live run, once an account's keys are in hand.

How it works is in the README (*Automatic ATH Móvil payments*) and at the top
of `lib/ath-movil/button/payments.ts`.

## Before

- [ ] `supabase db push` applies `20261223120000_ath_movil_payment_button.sql`
      (tables, trigger, `confirm_ath_movil_button_payment()`, the
      `ath-movil-sweep` pg_cron job).
- [ ] Production has `NEXT_PUBLIC_SITE_URL` on HTTPS and `CRON_SECRET` set:
      the webhook URL is built from the first, the sweep needs the second.
- [ ] Two ATH Móvil accounts for the test: the business's, and a personal one
      **with a different card** (ATH Móvil refuses a payment between the same
      card, `BTRA_0003`).

## Keys

1. ATH Business app → Settings → copy the public and private token.
2. `/admin/payments/accounts` → the account → **Add API Keys** → save.
3. Expect *Keys saved*. *ATH Móvil refused them* means the webhook
   subscription failed: check the tokens, and the server log line
   `Subscribing the ATH Móvil webhook failed`.

## First payment ($1)

Use a published test event priced at $1 (the minimum) paying into that
account.

1. Sign up, choose ATH Móvil, enter the personal phone, **Send to My ATH Móvil**.
2. The phone gets the notification; approve it.
3. Within a few seconds the page shows the confirmation and bib.
4. Check the row: `select status, reference_number, paid_total, settled_at
   from ath_movil_button_payments order by created_at desc limit 1;` →
   `completed`, a reference, `1.00`, settled.
5. In ATH Business the payment shows as an **ECOMMERCE** transaction.

Then, one at a time:

- [ ] **Decline** in the app → page says it was cancelled, nothing charged.
- [ ] **Let it expire** (10 minutes) → page says it expired.
- [ ] **Approve and close the tab** → confirmed within a minute by the sweep
      (or on reopening the register page); confirmation email arrives.
- [ ] **Refund**: approve a payment for a sign-up that cannot be confirmed —
      e.g. close registration on the test event while the payment waits →
      the money comes back and the runner gets the refund email.
- [ ] **Fallback**: remove the keys → the payment step shows the hand-sent
      instructions again.

## Things the documentation left open

These were guessed in `lib/ath-movil/button/api.ts`; the first run settles
them. Each one, if wrong, fails safe (the payment is not opened, or stays
open and expires; nobody is confirmed without ATH Móvil saying COMPLETED).

| Guess | If wrong |
| --- | --- |
| `findPayment` and `cancel` take the payment's `auth_token` as the bearer | `findPayment` errors: payments never confirm. Try the public token, or no bearer. |
| Amounts as numbers (`35.5`), not strings (`"35.50"`) | `createPayment` fails with `BTRA_0006` (invalid format); runners fall back to paying by hand. |
| Item `tax` and `metadata` may be `null` | Same as above. |
| The webhook subscription answers 2xx on success | Saving keys always warns *refused*; payments still work through polling and the sweep. |
| Webhook payloads carry `ecommerceId` | The webhook is ignored; the sweep still confirms within a minute. |
| Refund answers `{ refund: { status: "COMPLETED" } }` | A refund that went through is logged as failed and retried; ATH Móvil should refuse the second one. Check the logs for `ATH_MOVIL_REFUND_FAILED`. |

## Watching it

- `CRITICAL ATH_MOVIL_REFUND_FAILED` — a runner is owed money; the sweep
  retries each minute. Refund by hand in ATH Business if it keeps failing,
  then set `refunded_at` on the row.
- `CRITICAL ATH_MOVIL_PAYMENT_STUCK` — an approved payment could not be looked
  up for an hour and was given up; check it in ATH Business and confirm the
  sign-up by hand if it was paid.
