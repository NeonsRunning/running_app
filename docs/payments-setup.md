# Turning payments on

Runners can pay three ways: **card** (Stripe), **PayPal** and **ATH Móvil**.
Each switches itself on once what it needs is in place, and off when
something is missing; checkout then offers whatever methods remain. This page
lists what each one needs.

Environment variables go in `.env.local` for local work and in the hosting
platform's settings (Vercel → Project → Settings → Environment Variables) for
previews and production. **Redeploy after changing them**: a running
deployment keeps the values it was built with, and `NEXT_PUBLIC_` ones are
built into the page.

## Needed by all of them

| What | Why |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Confirms a paid sign-up on the server. Without it, card and PayPal are off. |
| `NEXT_PUBLIC_SITE_URL` (production, HTTPS) | Links in emails; ATH Móvil's webhook address is built from it. |
| `CRON_SECRET`, plus the two Vault secrets in the README's *Scheduled jobs* | The database calls the sweep jobs that finish PayPal and automatic ATH Móvil payments a runner walked away from. |
| `npm run db:push` | Applies the payment migrations to the database. Run it **before** deploying code that needs them. |

## Card payments (Stripe)

On when **both** keys are set:

| Variable | Where to get it |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe Dashboard → Developers → API keys (`sk_test_…` / `sk_live_…`) |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Same page (`pk_test_…` / `pk_live_…`) |
| `STRIPE_WEBHOOK_SECRET` | Developers → Webhooks → add an endpoint for `https://<site>/api/stripe/webhook` with `payment_intent.succeeded`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`; copy its signing secret (`whsec_…`) |

- Without `STRIPE_WEBHOOK_SECRET` cards still work, but the webhook answers
  503. A payment the page never heard back about isn't confirmed until the
  runner reopens the register page, and refunds and disputes made in Stripe
  aren't recorded. Set it everywhere but a quick local test; locally,
  `stripe listen --forward-to localhost:3000/api/stripe/webhook` prints one.
- Use the test pair (`sk_test_…`) everywhere but production. A live secret
  key outside a production build switches cards off on its own.
- Per race: **Accept card and PayPal payments** in the publish wizard
  (on by default).

## PayPal

On only when **all four** are set; with any missing, PayPal is not offered:

| Variable | Where to get it |
| --- | --- |
| `PAYPAL_CLIENT_ID` | developer.paypal.com → Apps & Credentials → your app (Sandbox or Live tab) |
| `PAYPAL_CLIENT_SECRET` | Same app |
| `PAYPAL_ENVIRONMENT` | `sandbox` or `live`, spelled out, and matching the app the keys came from |
| `PAYPAL_WEBHOOK_ID` | In the same app, Webhooks → add `https://<site>/api/paypal/webhook` with `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`, `PAYMENT.CAPTURE.REVERSED`, `CUSTOMER.DISPUTE.CREATED`, `CUSTOMER.DISPUTE.UPDATED`, `CUSTOMER.DISPUTE.RESOLVED`; copy the webhook's id |

- The database needs `20261224120000_paypal_payment_method.sql` and
  `20261224120100_paypal_payments.sql` (`npm run db:push`).
- `PAYPAL_ENVIRONMENT=live` outside a production build switches PayPal off.
- Per race: it follows **Accept card and PayPal payments**, as cards do.
- Testing in the sandbox and going live: [`paypal-payments.md`](paypal-payments.md).

## ATH Móvil

No environment variables. It's set up in the app, per business account and
per race.

**Paying by hand (reviewed by a person)**

1. Make yourself a platform admin (SQL editor; see the README, *ATH Móvil
   payments*).
2. At **/admin/payments/accounts**, add the ATH Móvil Business account: a
   name, its business path (`/NeonsRunning`), and the QR code exported from
   the ATH Business app. Optionally, name the organizer who holds the app, so
   they can approve payments for their own races.
3. In the publish wizard's **Registration** step, the organizer picks that
   account for the race. A race without an active account takes cards and
   PayPal only.

Runners then send the money and type their receipt's reference. The race's
organizer (or a platform admin, from **Payment Review**) confirms each payment.

**Automatic (Payment Button)**: confirmed without a review

4. In the ATH Business app → Settings, copy the account's public and private
   tokens.
5. At **/admin/payments/accounts** → the account → **Add API Keys**, save
   them. *Keys saved* means ATH Móvil accepted them.
6. Production needs `NEXT_PUBLIC_SITE_URL` on HTTPS (the webhook address) and
   `CRON_SECRET` (the sweep), and the database needs
   `20261223120000_ath_movil_payment_button.sql`.

ATH Móvil has no test environment, so first runs use real money. Follow
[`ath-movil-payment-button.md`](ath-movil-payment-button.md). Removing the
keys sends runners back to paying by hand.

## Checking what's on

- Card: the payment step shows the card form, not *Online payment isn't
  available right now*.
- PayPal: **PayPal** appears in the payment method picker.
- ATH Móvil: **ATH Móvil** appears in the picker on a race with an account;
  with keys, it asks for the runner's phone number instead of a reference.
- An organizer can't save a race with **Accept card and PayPal payments**
  off and no active ATH Móvil account.
