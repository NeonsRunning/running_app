import "server-only";
import { after } from "next/server";
import { clock } from "@/lib/events/queries";
import { DEFAULT_LOCALE, isLocale, localizePath, type Locale } from "@/lib/i18n/config";
import { formatClock, formatLongDate, formatMoney } from "@/lib/i18n/format";
import { distanceLabel } from "@/lib/i18n/labels";
import { getTranslator } from "@/lib/i18n/server";
import { siteOrigin } from "@/lib/site-url";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/lib/supabase/database.types";
import { hasBrevoEnv } from "./brevo";
import { queueEmails } from "./outbox";
import { escape, INK, LIME, LINE, MUTED } from "./layout";

/**
 * "You're in" — the email a runner gets once their payment confirms a
 * registration.
 *
 * `settlePayment()` schedules it for every confirmation it sees, and more
 * than one caller can see the same one, so it is claimed first: the update
 * that sets `confirmation_email_sent_at` while it is still null wins, and
 * only the winner writes the email. It goes through the outbox
 * (lib/email/outbox.ts), which retries a failed send, so a Brevo hiccup no
 * longer loses it. If it cannot even be queued, the claim is given back.
 *
 * Runs after the response with `after()`, so neither the confirmation screen
 * nor the webhook waits on Brevo, and an email failure never turns into a
 * failed sign-up. Written in the language the runner last registered in.
 *
 * One email per sign-up, to the adult: the children on it are listed with
 * their distances and bibs. An adult who signed up only children has no bib
 * or distance of their own, and the email says whose spots are confirmed.
 */

type Registration = Tables<"registrations">;

export async function scheduleRegistrationEmail(
  registration: Registration,
): Promise<void> {
  if (!hasBrevoEnv() || registration.confirmation_email_sent_at) return;

  const origin = await siteOrigin();
  after(() =>
    sendRegistrationEmail(registration.id, origin).catch((err) => {
      console.error(`Confirmation email for ${registration.id} failed:`, err);
    }),
  );
}

async function sendRegistrationEmail(registrationId: string, origin: string) {
  const admin = createAdminClient();

  const { data: claimed } = await admin
    .from("registrations")
    .update({ confirmation_email_sent_at: new Date().toISOString() })
    .eq("id", registrationId)
    .eq("status", "confirmed")
    .is("confirmation_email_sent_at", null)
    .select("*")
    .maybeSingle();
  // Sent already, or being sent by another caller.
  if (!claimed) return;

  try {
    const [
      { data: event },
      { data: category },
      { data: profile },
      { data: kids },
      { data: shirtRows },
    ] = await Promise.all([
        admin
          .from("events")
          .select(
            "name, slug, event_date, end_date, start_time, anywhere, venue, city, region, donation_recipient",
          )
          .eq("id", claimed.event_id)
          .single(),
        // An adult who signed up only children has no distance of their own.
        claimed.category_id
          ? admin
              .from("event_categories")
              .select("distance, start_time")
              .eq("id", claimed.category_id)
              .single()
          : { data: null },
        admin
          .from("profile_private")
          .select("locale")
          .eq("id", claimed.runner_id)
          .maybeSingle(),
        admin
          .from("registration_children")
          .select(
            "first_name, last_name, bib, medal_by_mail, category:event_categories!registration_children_category_id_fkey (distance)",
          )
          .eq("registration_id", claimed.id)
          .is("cancelled_at", null)
          .order("position"),
        // The shirts on the order, and which design on a race that shows them.
        admin
          .from("registration_shirts")
          .select("size, design:event_shirts!registration_shirts_design_id_fkey (name)")
          .eq("registration_id", claimed.id)
          .order("position"),
      ]);
    if (!event || (claimed.category_id && !category)) {
      throw new Error("Event or category not found.");
    }
    const children = (kids ?? []).map((c) => ({
      name: `${c.first_name} ${c.last_name}`.trim(),
      bib: c.bib,
      distance: c.category?.distance ?? null,
      medalByMail: Boolean(c.medal_by_mail),
    }));
    if (!category && children.length === 0) {
      throw new Error("A sign-up with nobody running.");
    }

    const locale =
      profile && isLocale(profile.locale) ? profile.locale : DEFAULT_LOCALE;
    const email = await composeEmail({
      registration: claimed,
      event,
      category,
      children,
      shirts: (shirtRows ?? []).map((s) => ({
        size: s.size,
        design: s.design?.name ?? null,
      })),
      locale,
      eventUrl: `${origin}${localizePath(`/events/${event.slug}`, locale)}`,
    });

    await queueEmails([
      {
        to: {
          email: claimed.email,
          name: `${claimed.first_name} ${claimed.last_name}`,
        },
        ...email,
        tags: ["registration-confirmed"],
      },
    ]);
  } catch (err) {
    // Not even queued: give the claim back so a later confirmation retries.
    await admin
      .from("registrations")
      .update({ confirmation_email_sent_at: null })
      .eq("id", registrationId);
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Content                                                                    */
/* -------------------------------------------------------------------------- */

async function composeEmail({
  registration,
  event,
  category,
  children,
  shirts,
  locale,
  eventUrl,
}: {
  registration: Registration;
  event: Pick<
    Tables<"events">,
    | "name"
    | "event_date"
    | "end_date"
    | "start_time"
    | "anywhere"
    | "venue"
    | "city"
    | "region"
    | "donation_recipient"
  >;
  /** The adult's distance; null when they signed up only children. */
  category: Pick<Tables<"event_categories">, "distance" | "start_time"> | null;
  children: {
    name: string;
    bib: number | null;
    distance: Tables<"event_categories">["distance"] | null;
    /** Their medal rides in the order's shipment. */
    medalByMail: boolean;
  }[];
  /** The shirts on the order; `design` is null on a race that shows none. */
  shirts: { size: string; design: string | null }[];
  locale: Locale;
  eventUrl: string;
}): Promise<{ subject: string; html: string; text: string }> {
  const t = await getTranslator(locale);
  const k = (key: string) => `emails.registrationConfirmed.${key}`;
  const bib = String(registration.bib ?? "");
  const athMovil = registration.payment_method === "ath_movil";
  const paypal = registration.payment_method === "paypal";

  // The children's medals that ride in the order's shipment.
  const kidMedals = children.filter((c) => c.medalByMail).length;
  const extras = [
    ...shirts.map((s) =>
      t(k("shirt"), { size: s.design ? `${s.design}, ${s.size}` : s.size }),
    ),
    registration.wants_photos ? t(k("photos")) : null,
    Number(registration.donation) > 0
      ? `${
          event.donation_recipient
            ? t(k("donationTo"), { recipient: event.donation_recipient })
            : t(k("donation"))
        } · ${formatMoney(Number(registration.donation), locale)}`
      : null,
    registration.ships_by_mail ? t(k("mail")) : null,
    // Shirts are mailed on their own when the kit is not.
    registration.shirts_by_mail && !registration.ships_by_mail
      ? t(k("shirtsMail"))
      : null,
    kidMedals > 0 ? t(k("childMedalsMail"), { count: kidMedals }) : null,
  ].filter((v): v is string => v !== null);
  // One line, so the text version reads as a single row too. An order of only
  // children has an address for their medals alone, and one with shirts for
  // those.
  const mailTo =
    (registration.ships_by_mail || registration.shirts_by_mail || kidMedals > 0) &&
    registration.mailing_address
      ? registration.mailing_address
          .split(/\s*\n\s*/)
          .filter(Boolean)
          .join(", ")
      : null;

  const location = event.anywhere
    ? t("events.anywhere.place", { region: event.region })
    : [event.venue, event.city].filter(Boolean).join(", ");
  // A category without its own time starts with the event; an event without
  // one runs any time across its dates, or has not announced it yet.
  const startTime = category?.start_time ?? event.start_time;
  const start = startTime
    ? formatClock(clock(startTime), locale)
    : t(event.end_date ? "labels.start.anytime" : "labels.start.tba");

  /** Label and value, in the order they read. Missing values are left out. */
  const rows: [string, string][] = [
    [t(k("race")), event.name],
    ...(category
      ? [[t(k("distance")), distanceLabel(t, category.distance)] as [string, string]]
      : []),
    ...(event.event_date
      ? [[t(k("date")), formatLongDate(event.event_date, locale)] as [string, string]]
      : []),
    [t(k("start")), start],
    ...(location ? [[t(k("location")), location] as [string, string]] : []),
    // One row per child: who, what they run, and the bib to pick up.
    ...children.map(
      (c) =>
        [
          c.name,
          [
            c.distance ? distanceLabel(t, c.distance) : null,
            c.bib !== null ? t(k("childBib"), { bib: c.bib }) : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ] as [string, string],
    ),
    ...(extras.length ? [[t(k("extras")), extras.join(" · ")] as [string, string]] : []),
    ...(mailTo ? [[t(k("mailTo")), mailTo] as [string, string]] : []),
    [
      t(k(athMovil ? "totalAthMovil" : paypal ? "totalPayPal" : "total")),
      formatMoney(Number(registration.amount), locale),
    ],
  ];

  const subject = t(k("subject"), { event: event.name });
  const heading = t(k("heading"), { name: registration.first_name });
  const introKey = !category
    ? k("introGuardian")
    : children.length
      ? k("introWithChildren")
      : k("intro");
  const intro = t(introKey, { event: event.name });
  const cta = t(k("cta"));
  // No card receipt follows an ATH Móvil or PayPal payment; each keeps its own.
  const footer = t(k(athMovil ? "footerAthMovil" : paypal ? "footerPayPal" : "footer"), {
    event: event.name,
  });

  const text = [
    heading,
    "",
    intro,
    "",
    ...(category ? [`${t(k("bib"))}: ${bib}`] : []),
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    `${cta}: ${eventUrl}`,
    "",
    footer,
  ].join("\n");

  const rowHtml = rows
    .map(
      ([label, value]) => `
        <tr>
          <td style="padding:10px 0;border-top:1px solid ${LINE};color:${MUTED};font-size:13px;width:38%;vertical-align:top;">${escape(label)}</td>
          <td style="padding:10px 0;border-top:1px solid ${LINE};color:${INK};font-size:14px;font-weight:600;vertical-align:top;">${escape(value)}</td>
        </tr>`,
    )
    .join("");

  const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;">${escape(category ? t(k("preheader"), { bib }) : t(k("preheaderGuardian")))}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;">
        <tr><td style="background:${INK};padding:20px 28px;color:${LIME};font-size:15px;font-weight:800;letter-spacing:2px;">NEONS RUNNING</td></tr>
        <tr><td style="padding:28px 28px 8px;">
          <h1 style="margin:0 0 12px;color:${INK};font-size:26px;line-height:1.2;">${escape(heading)}</h1>
          <p style="margin:0;color:#333333;font-size:15px;line-height:1.5;">${escape(intro)}</p>
        </td></tr>
        ${
          category
            ? `<tr><td style="padding:20px 28px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${INK};border-radius:10px;">
            <tr><td style="padding:18px 22px;">
              <div style="color:${LIME};font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">${escape(t(k("bib")))}</div>
              <div style="color:#ffffff;font-size:44px;font-weight:800;line-height:1.1;margin-top:4px;">${escape(bib)}</div>
            </td></tr>
          </table>
        </td></tr>`
            : ""
        }
        <tr><td style="padding:${category ? "0" : "12px"} 28px 8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowHtml}
          </table>
        </td></tr>
        <tr><td style="padding:20px 28px 28px;">
          <a href="${escape(eventUrl)}" style="display:inline-block;background:${LIME};color:${INK};text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:999px;">${escape(cta)}</a>
        </td></tr>
        <tr><td style="padding:18px 28px;border-top:1px solid ${LINE};color:${MUTED};font-size:12px;line-height:1.5;">${escape(footer)}</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}
