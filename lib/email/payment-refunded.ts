import "server-only";
import { after } from "next/server";
import { DEFAULT_LOCALE, localizePath } from "@/lib/i18n/config";
import { formatMoney } from "@/lib/i18n/format";
import { getTranslator } from "@/lib/i18n/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasBrevoEnv, sendEmail } from "./brevo";
import { renderEmail } from "./layout";
import { getLocaleOf } from "./recipient";
import { siteOrigin } from "@/lib/site-url";

/**
 * "We refunded your payment" — the email a runner gets when a payment that
 * could not become a registration is refunded, with why: a card payment in
 * `settlePayment()`, or an ATH Móvil Payment Button payment in
 * `lib/ath-movil/button/payments.ts`.
 *
 * Several callers can refund the same payment; only the one whose refund
 * actually went through schedules this, so it goes out once. The
 * registration may be gone by now, so everything is read from the payment
 * itself: where its receipt went and what it was for.
 */

/** Why the payment was refunded. A key under `emails.paymentRefunded.reasons`. */
export type RefundReason =
  | "soldOut"
  | "registrationMissing"
  | "amountMismatch"
  | "paymentUnderReview"
  | "registrationClosed"
  | "registrationCancelled"
  | "duplicate";

/** A refunded payment, whichever way it was made. */
export type RefundedPayment = {
  /** The PaymentIntent's or the ATH Móvil payment's id, for the logs. */
  id: string;
  /** Where the receipt went; no email without one. */
  email: string | null | undefined;
  eventId?: string | null;
  runnerId?: string | null;
  /** In dollars. */
  amount: number;
};

export async function schedulePaymentRefundedEmail(
  payment: RefundedPayment,
  reason: RefundReason,
): Promise<void> {
  const to = payment.email;
  if (!hasBrevoEnv() || !to) return;

  const origin = await siteOrigin();
  after(() =>
    sendPaymentRefundedEmail(payment, to, reason, origin).catch((err) => {
      console.error(`Refund email for ${payment.id} failed:`, err);
    }),
  );
}

async function sendPaymentRefundedEmail(
  payment: RefundedPayment,
  to: string,
  reason: RefundReason,
  origin: string,
) {
  const { eventId, runnerId } = payment;
  const [{ data: event }, locale] = await Promise.all([
    eventId
      ? createAdminClient()
          .from("events")
          .select("name, slug, status")
          .eq("id", eventId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    runnerId ? getLocaleOf(runnerId) : DEFAULT_LOCALE,
  ]);
  const eventName = event?.name ?? "";

  const t = await getTranslator(locale);
  const k = (key: string) => `emails.paymentRefunded.${key}`;
  const rows: [string, string][] = [
    ...(eventName ? [[t(k("race")), eventName] as [string, string]] : []),
    [t(k("amount")), formatMoney(payment.amount, locale)],
  ];

  await sendEmail({
    to: { email: to },
    ...renderEmail({
      locale,
      subject: eventName
        ? t(k("subject"), { event: eventName })
        : t(k("subjectNoEvent")),
      preheader: t(k("preheader")),
      heading: t(k("heading")),
      intro: [t(k(`reasons.${reason}`)), t(k("timing"))],
      rows,
      // Back to the race when it still takes sign-ups; a confirmed runner
      // (`duplicate`) lands on their registration there too.
      cta:
        event && event.status === "published"
          ? {
              label: t(k(reason === "duplicate" ? "ctaView" : "ctaRegister")),
              url: `${origin}${localizePath(`/events/${event.slug}`, locale)}`,
            }
          : undefined,
      footer: t(k("footer")),
    }),
    tags: ["payment-refunded"],
  });
}
