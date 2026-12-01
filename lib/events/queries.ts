import { cache } from "react";
import { createClient as createBareClient } from "@supabase/supabase-js";
import { paymentCode, toAthMovilAccount } from "@/lib/ath-movil/config";
import { addDays, puertoRicoToday } from "@/lib/dates";
import { eventImageUrl } from "@/lib/events/images";
import { LOCALE_TAGS, type Locale } from "@/lib/i18n/config";
import { formatMonthShort, formatWeekdayShort } from "@/lib/i18n/format";
import { getTranslator } from "@/lib/i18n/server";
import type { Translate } from "@/lib/i18n/translate";
import { initialsOf } from "@/lib/profile/queries";
import { isEndingSoon, isNewEvent, registrationStatus } from "./availability";
import { activeSalePercent, salePrice } from "./pricing";
import { EVENTS_PAGE_SIZE, type EventPage, type EventSearch } from "./search";
import { hasSupabaseEnv, supabaseEnv } from "@/lib/supabase/env";
import { selectAll } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import type { Database, Tables } from "@/lib/supabase/database.types";
import type {
  AidStation,
  Organizer,
  Runner,
  RunningEvent,
  ScheduleItem,
  ShirtDesign,
} from "@/lib/types";

/**
 * Reading events.
 *
 * Every race is a row in the `events` table, written by organizers from
 * /publish. Rows are mapped into the `RunningEvent` shape the cards, filters
 * and detail tabs render.
 */

const EVENT_COLUMNS = `
  *,
  event_categories (*),
  organizer:profiles!events_organizer_id_fkey (id, full_name, bio, created_at),
  ath_movil_account:ath_movil_accounts!events_ath_movil_account_id_fkey (id, label, path, qr_path, active, button_enabled)
`;

type EventRow = Tables<"events"> & {
  event_categories: Tables<"event_categories">[];
  organizer: Pick<
    Tables<"profiles">,
    "id" | "full_name" | "bio" | "created_at"
  > | null;
  ath_movil_account: Pick<
    Tables<"ath_movil_accounts">,
    "id" | "label" | "path" | "qr_path" | "active" | "button_enabled"
  > | null;
};

/**
 * A published row. Drafts may leave these empty; the
 * `events_published_complete` check guarantees a published row does not.
 * Venue and city stay nullable: a race run anywhere in the region has none.
 */
type PublishedRow = EventRow & {
  [K in "type" | "event_date" | "registration_closes"]: NonNullable<EventRow[K]>;
};

function isPublished(row: EventRow): row is PublishedRow {
  return (
    row.status === "published" &&
    row.type !== null &&
    row.event_date !== null &&
    row.registration_closes !== null &&
    (row.anywhere || (row.venue !== null && row.city !== null))
  );
}

/** Category id to runners signed up. */
type Counts = Map<string, number>;

/** "18:30:00" → "6:30 PM", the clock format the fixtures and `formatClock` use. */
export function clock(time: string): string {
  const [h, m] = time.split(":");
  const hour = Number(h);
  return `${hour % 12 || 12}:${m} ${hour >= 12 ? "PM" : "AM"}`;
}

/** Today on the island, where every race is dated; see `lib/dates.ts`. */
export function todayIso(): string {
  return puertoRicoToday();
}

function toEvent(
  row: PublishedRow,
  counts: Counts,
  locale: Locale,
  t: Translate,
): RunningEvent {
  const categories = [...row.event_categories]
    .sort((a, b) => a.position - b.position)
    .map((c) => ({
      id: c.id,
      name: c.distance,
      distanceKm: Number(c.distance_km),
      price: Number(c.price),
      // A category without its own time starts with the event.
      startTime: c.start_time
        ? clock(c.start_time)
        : row.start_time
          ? clock(row.start_time)
          : undefined,
      wave: "Open",
      capacity: c.capacity,
      registered: counts.get(c.id) ?? 0,
    }));

  const capacity =
    row.capacity ?? categories.reduce((sum, c) => sum + c.capacity, 0);
  const registered = categories.reduce((sum, c) => sum + c.registered, 0);
  const status = registrationStatus(row, registered, capacity, categories);
  // Hidden spots: the counts never reach the page, only whether a category
  // still has room.
  const shown = row.show_spots_left;
  // The sale on today. A race no longer taking sign-ups shows its usual
  // prices: there is nothing left to buy at the sale's.
  const salePercent =
    status === "closed" || status === "full"
      ? 0
      : activeSalePercent(
          {
            onSale: row.on_sale,
            percent: row.sale_percent,
            starts: row.sale_starts,
            ends: row.sale_ends,
          },
          todayIso(),
        );
  const shownCategories = categories.map((c) => ({
    ...c,
    price: salePrice(c.price, salePercent),
    ...(salePercent > 0 ? { fullPrice: c.price } : {}),
    capacity: shown ? c.capacity : 0,
    registered: shown ? c.registered : 0,
    full: row.sold_out || c.registered >= c.capacity,
  }));
  const fromFullPrice = categories.length
    ? Math.min(...categories.map((c) => c.price))
    : 0;
  const [year, , day] = row.event_date.split("-");
  const description = row.description
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const aidStations = (row.aid_stations as Omit<AidStation, "label">[]).map(
    (a, i) => ({
      ...a,
      label: t("events.tabs.aidStationLabel", { n: i + 1 }),
    }),
  );

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    // The first paragraph doubles as the card's one-liner.
    tagline: description[0] ?? "",
    description,
    type: row.type,
    image: eventImageUrl(row.image_path),
    routeImage: eventImageUrl(row.route_image_path),
    medalImage: eventImageUrl(row.medal_image_path),
    acceptsResults: row.accepts_results,
    soldOut: row.sold_out,
    showSpotsLeft: shown,
    finished: (row.end_date ?? row.event_date) < todayIso(),
    // A race already run, listed as a reference, is not news.
    isNew:
      (row.end_date ?? row.event_date) >= todayIso() &&
      isNewEvent(row.created_at),
    endingSoon: isEndingSoon(row, status),
    mailsMedals: row.mails_medals,
    chargesSalesTax: row.charges_sales_tax,
    allowsChildren: row.allows_children,
    childPrice: salePrice(Number(row.child_price), salePercent),
    sale:
      salePercent > 0
        ? {
            percent: salePercent,
            endsOn: row.sale_ends ?? undefined,
            fromFullPrice: fromFullPrice,
            childFullPrice: Number(row.child_price),
          }
        : undefined,
    anywhere: row.anywhere,
    city: row.anywhere ? t("events.anywhere.short") : (row.city ?? ""),
    region: row.region,
    place: row.anywhere
      ? t("events.anywhere.place", { region: row.region })
      : `${row.city}, ${row.region}`,
    venue: row.anywhere
      ? t("events.anywhere.place", { region: row.region })
      : (row.venue ?? ""),
    address: row.anywhere
      ? t("events.anywhere.address", { region: row.region })
      : [row.address, row.city, row.postal_code].filter(Boolean).join(", "),
    date: row.event_date,
    dow: formatWeekdayShort(row.event_date, locale),
    day,
    month: formatMonthShort(row.event_date, locale),
    year,
    endDate: row.end_date ?? undefined,
    end:
      row.end_date && row.end_date > row.event_date
        ? {
            dow: formatWeekdayShort(row.end_date, locale),
            day: row.end_date.split("-")[2],
            month: formatMonthShort(row.end_date, locale),
          }
        : undefined,
    startTime: row.start_time ? clock(row.start_time) : undefined,
    registrationCloses: new Date(
      `${row.registration_closes}T12:00:00`,
    ).toLocaleDateString(LOCALE_TAGS[locale], {
      month: "long",
      day: "numeric",
    }),
    registrationOpens: row.registration_opens
      ? new Date(`${row.registration_opens}T12:00:00`).toLocaleDateString(
          LOCALE_TAGS[locale],
          { month: "long", day: "numeric" },
        )
      : undefined,
    registrationStatus: status,
    statusLabel: t(`labels.status.${status}`),
    difficulty: row.difficulty,
    terrain: row.terrain,
    surface: row.terrain,
    elevationGain: row.elevation_gain,
    cutoff: row.cutoff,
    minimumAge: row.minimum_age,
    categories: shownCategories,
    featuredDistance: categories[0]?.name ?? "5K",
    fromPrice: salePrice(fromFullPrice, salePercent),
    registered: shown ? registered : 0,
    capacity: shown ? capacity : 0,
    organizerId: row.organizer_id,
    // Nothing in the wizard describes the race kit yet.
    included: [],
    schedule: row.schedule as ScheduleItem[],
    aidStations,
    parking: row.parking,
    directions: row.directions,
    popularity: shown ? registered : 0,
    bookable: true,
    shirtSizes: row.shirt_sizes,
    extras: {
      shirtPrice:
        row.offers_shirt && row.shirt_sizes.length ? Number(row.shirt_price) : null,
      shirtShippingPrice:
        row.offers_shirt && row.shirt_sizes.length
          ? Number(row.shirt_shipping_price)
          : null,
      photoPrice: row.offers_photos ? Number(row.photo_price) : null,
      donationRecipient:
        row.accepts_donations && row.donation_recipient
          ? row.donation_recipient
          : null,
      shippingPrice: row.offers_mail ? Number(row.shipping_price) : null,
      childShippingPrice:
        row.offers_mail && row.mails_medals && row.allows_children
          ? Number(row.child_shipping_price)
          : null,
    },
    athMovil: row.ath_movil_account?.active
      ? toAthMovilAccount(row.ath_movil_account)
      : undefined,
  };
}

/**
 * The organizer card for a database event, built from the public profile.
 * A private profile reads as null under row-level security, so the race
 * still renders, credited to its name only.
 */
function toOrganizer(row: PublishedRow): Organizer {
  const name = row.organizer?.full_name ?? "NEONS RUNNING";
  return {
    id: row.organizer_id,
    name,
    initials: initialsOf(name),
    verified: false,
    since: new Date(row.organizer?.created_at ?? row.created_at).getFullYear(),
    eventsHosted: 0,
    finishers: 0,
    rating: 0,
    website: "",
    instagram: "",
    email: "",
    blurb: row.organizer?.bio ?? "",
  };
}

/**
 * Rows, or nothing. A database hiccup should cost the listing its new races,
 * not the whole page.
 */
async function selectEvents(where: {
  slug?: string;
  slugs?: string[];
  from?: string;
  ids?: string[];
  /** Only races marked sold out that ended before this day, newest first. */
  soldOutBefore?: string;
  /** The first this many, soonest first; otherwise every match. */
  limit?: number;
}): Promise<PublishedRow[]> {
  if (!hasSupabaseEnv()) return [];
  if (where.slugs?.length === 0 || where.ids?.length === 0) return [];

  const supabase = await createClient();
  const page = (from: number, to: number) => {
    // Explicit, though the policy already hides other people's drafts: an
    // organizer's own drafts must not show up in the public listing either.
    let query = supabase
      .from("events")
      .select(EVENT_COLUMNS)
      .eq("status", "published");
    if (where.slug) query = query.eq("slug", where.slug);
    if (where.slugs) query = query.in("slug", where.slugs);
    if (where.ids) query = query.in("id", where.ids);
    // Listed until its last day has passed, not just its first.
    if (where.from) query = query.gte("last_day", where.from);
    if (where.soldOutBefore)
      query = query.eq("sold_out", true).lt("last_day", where.soldOutBefore);
    return query
      .order("event_date", { ascending: !where.soldOutBefore })
      .order("id")
      .range(from, to);
  };
  // Paged otherwise: every published race, as the sitemap asks for, can pass
  // the API's 1000-row cap. Ordered by id after the date, so pages neither
  // repeat nor skip a race.
  const { data, error } = where.limit
    ? await page(0, where.limit - 1)
    : await selectAll(page);
  return error ? [] : (data as unknown as EventRow[]).filter(isPublished);
}

/**
 * How many paid runners are in each category of these events. Counts only:
 * the registrations themselves are private to runner and organizer.
 */
export async function registrationCounts(eventIds: string[]): Promise<Counts> {
  if (!hasSupabaseEnv() || eventIds.length === 0) return new Map();

  const supabase = await createClient();
  const { data } = await supabase.rpc("registration_counts", {
    p_event_ids: eventIds,
  });
  return new Map((data ?? []).map((r) => [r.category_id, Number(r.registered)]));
}

/**
 * The shirt designs an event has on offer, in the organizer's order, for the
 * sign-up's extras step. Empty when the event shows none — the shirt is then
 * bought by size alone — and on a failed read, where `register_for_event()`
 * still refuses a shirt without a design.
 */
export async function getShirtDesigns(eventId: string): Promise<ShirtDesign[]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_shirts")
    .select("id, name, image_path")
    .eq("event_id", eventId)
    .eq("offered", true)
    .order("position")
    .order("id");
  if (error) {
    // Most often a migration still to push.
    console.error(`Shirt designs of ${eventId} failed to load:`, error.message);
    return [];
  }

  return data.flatMap((d) => {
    const image = eventImageUrl(d.image_path);
    return image ? [{ id: d.id, name: d.name, image }] : [];
  });
}

export type PlatformStats = {
  races: number;
  runners: number;
  organizers: number;
  clubs: number;
};

/**
 * The landing page's headline totals, from `platform_stats()`. Zeros when
 * there is no database to ask or the call fails; never fixture figures.
 */
export async function getPlatformStats(): Promise<PlatformStats> {
  const empty = { races: 0, runners: 0, organizers: 0, clubs: 0 };
  if (!hasSupabaseEnv()) return empty;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_stats");
  // Most often the migration has not been pushed; say so rather than show
  // zeros that look like real figures.
  if (error) console.error("platform_stats() failed:", error.message);
  const row = data?.[0];
  return row
    ? {
        races: Number(row.races),
        runners: Number(row.runners),
        organizers: Number(row.organizers),
        clubs: Number(row.clubs),
      }
    : empty;
}

/**
 * The caller's own paid sign-up for an event, if they have one. One still
 * waiting on its payment does not count.
 */
export async function getOwnRegistration(
  runnerId: string,
  eventId: string,
): Promise<{
  /** Null when they signed up only children. */
  categoryId: string | null;
  /** Null when they signed up only children: the bibs are the children's. */
  bib: number | null;
  amount: number;
  email: string;
  name: string;
  /** The children on the sign-up, as listed on the form. */
  children: { name: string; bib: number | null; categoryId: string }[];
} | null> {
  if (!hasSupabaseEnv()) return null;

  const supabase = await createClient();
  const { data } = await supabase
    .from("registrations")
    .select(
      "category_id, bib, amount, email, first_name, last_name, children:registration_children (first_name, last_name, bib, category_id, position, cancelled_at)",
    )
    .eq("runner_id", runnerId)
    .eq("event_id", eventId)
    .eq("status", "confirmed")
    .maybeSingle();

  return data
    ? {
        categoryId: data.category_id,
        bib: data.bib,
        amount: Number(data.amount),
        email: data.email,
        name: `${data.first_name} ${data.last_name}`.trim(),
        children: data.children
          // One the organizer took off the order is no longer coming.
          .filter((c) => c.cancelled_at === null)
          .sort((a, b) => a.position - b.position)
          .map((c) => ({
            name: `${c.first_name} ${c.last_name}`.trim(),
            bib: c.bib,
            categoryId: c.category_id,
          })),
      }
    : null;
}

/**
 * Where the caller's unpaid sign-up for an event stands with ATH Móvil:
 * waiting for someone to find the payment in the ATH Móvil Business account
 * it went to (`submitted`), or sent back because they could not
 * (`rejected`). Null when neither applies.
 */
export async function getAthMovilStatus(
  runnerId: string,
  eventId: string,
): Promise<
  | {
      state: "submitted";
      /** Null when they signed up only children. */
      categoryId: string | null;
      submission: {
        amount: number;
        email: string;
        reference: string;
        code: string;
        path: string;
      };
    }
  | { state: "rejected" }
  | null
> {
  if (!hasSupabaseEnv()) return null;

  const supabase = await createClient();
  const { data } = await supabase
    .from("registrations")
    .select(
      "id, category_id, amount, email, payment_reference, payment_submitted_at, payment_rejected_at, account:ath_movil_accounts!registrations_ath_movil_account_id_fkey (path)",
    )
    .eq("runner_id", runnerId)
    .eq("event_id", eventId)
    .eq("status", "pending")
    .maybeSingle();

  if (data?.payment_submitted_at) {
    return {
      state: "submitted",
      categoryId: data.category_id,
      submission: {
        amount: Number(data.amount),
        email: data.email,
        reference: data.payment_reference ?? "",
        code: paymentCode(data.id),
        path: data.account?.path ?? "",
      },
    };
  }
  return data?.payment_rejected_at ? { state: "rejected" } : null;
}

/**
 * Slugs of the races a runner has saved. Empty on any failure: a missing
 * heart is a better outcome than a broken page.
 */
export const getSavedSlugs = cache(async function getSavedSlugs(
  runnerId: string,
): Promise<string[]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("saved_events")
    .select("event_slug")
    .eq("runner_id", runnerId);

  return error || !data ? [] : data.map((r) => r.event_slug);
});

/** Ids of the database races a runner has signed up and paid for. */
export async function getRegisteredEventIds(
  runnerId: string,
): Promise<string[]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("registrations")
    .select("event_id")
    .eq("runner_id", runnerId)
    .eq("status", "confirmed");

  return error || !data ? [] : data.map((r) => r.event_id);
}

/**
 * A runner's current sign-ups on published races whose last day has not
 * passed yet, soonest first. A race drops off the list the day after it ends
 * — the runner has either run it or missed it by then. One with an accepted
 * result drops off as soon as the organizer accepts it.
 *
 * A sign-up of only children has no distance or bib of its own; it is listed
 * with how many children are on it.
 *
 * Paid sign-ups come with their bib. Unpaid ones come flagged `pending` while
 * their spot is still held: a card payment in progress, or an ATH Móvil
 * payment waiting for review (held until reviewed). A lapsed hold or a
 * rejected payment no longer holds a spot, so it is left out.
 *
 * Row-level security limits `registrations` to the runner's own rows (and an
 * organizer's own races), so this is only meaningful for the signed-in
 * runner's own profile.
 */
export async function getUpcomingRegistrations(
  runnerId: string,
): Promise<Runner["upcoming"]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  const [{ data, error }, { data: finished }] = await Promise.all([
    supabase
      .from("registrations")
      .select(
        "id, bib, status, category:event_categories(distance), children:registration_children(cancelled_at), event:events!inner(slug, event_date, last_day, status)",
      )
      .eq("runner_id", runnerId)
      .or(`status.eq.confirmed,hold_expires_at.gt.${new Date().toISOString()}`)
      .eq("event.status", "published")
      .gte("event.last_day", todayIso()),
    supabase
      .from("race_results")
      .select("registration_id")
      .eq("runner_id", runnerId)
      .eq("status", "accepted"),
  ]);

  if (error || !data) return [];

  // A result the organizer accepted means the race is already run, even if
  // its last day has not passed yet.
  const run = new Set((finished ?? []).map((r) => r.registration_id));

  return data
    .filter((r) => !run.has(r.id))
    .sort((a, b) =>
      (a.event.event_date ?? "").localeCompare(b.event.event_date ?? ""),
    )
    .map((r) => ({
      eventSlug: r.event.slug,
      bib: r.bib === null ? "" : String(r.bib),
      category: r.category?.distance ?? null,
      children: r.children.filter((c) => c.cancelled_at === null).length,
      // Database races have a single open wave; see `toEvent`.
      wave: "Open",
      pending: r.status === "pending",
    }));
}

/** A race kit or finisher medal on its way to the runner by mail. */
export type MailItem = {
  /** A shipment, or a medal the runner picks up in person. */
  kind: "shipment" | "pickup";
  /** What the shipment holds. */
  kit: boolean;
  /** The shirts on the order, which are always mailed. */
  shirts: boolean;
  medal: boolean;
  /** How many medals of the children on the order ride in it. */
  childMedals: number;
  registrationId: string;
  eventName: string;
  eventSlug: string;
  eventDate: string | null;
  /** Whether the event page still exists to link to. */
  eventListed: boolean;
  /**
   * `waiting`: its medal is not earned yet — `waitingFor` says what for.
   * `preparing`: the organizer has yet to mail it.
   * `shipped`: all of it is on its way.
   * `pickup`: a medal the runner picks up in person; `pickedUp` once they have.
   */
  status: "waiting" | "preparing" | "shipped" | "pickup" | "pickedUp";
  waitingFor: "result" | "raceDay" | null;
  /** Null until the organizer marks it shipped. A kit can leave ahead of its medal. */
  shippedAt: string | null;
  tracking: string | null;
  pickedUpAt: string | null;
  /** The medal has yet to be handed over, so the runner may still change how. */
  medalPending: boolean;
  /** They paid for "send by mail", so the mail stays open to them. */
  paidMail: boolean;
  medalByMail: boolean;
  address: string | null;
};

/**
 * What the runner has coming, whatever the race date: one shipment per
 * sign-up, kit, shirts and medal together with the medals of the children on it, and
 * otherwise the finisher medal they pick up on a race that tracks them. An
 * adult who signed up only children ran nothing, so has no medal of their own. A tracking number matters after the race
 * leaves the calendar. A medal whose finish was disqualified is left out
 * unless it was already handed over.
 *
 * Still to come first — a shipment missing its address at the very top — then
 * the most recently handed over.
 */
export async function getMailItems(runnerId: string): Promise<MailItem[]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("registrations")
    .select(
      "id, racing, ships_by_mail, shirts_by_mail, mailing_address, shipped_at, shipping_tracking, medal_by_mail, medal_shipped_at, medal_picked_up_at, event:events(name, slug, event_date, last_day, status, mails_medals, accepts_results), result:race_results!race_results_registration_id_fkey (status), children:registration_children (medal_by_mail, medal_shipped_at, cancelled_at)",
    )
    .eq("runner_id", runnerId)
    .eq("status", "confirmed");

  if (error || !data) return [];

  const today = todayIso();
  const items = data.flatMap((r): MailItem[] => {
    const ev = r.event;
    if (!ev) return [];
    const base = {
      registrationId: r.id,
      eventName: ev.name,
      eventSlug: ev.slug,
      eventDate: ev.event_date,
      eventListed: ev.status === "published",
    };
    const out: MailItem[] = [];

    const result = r.result?.status ?? null;
    const handedOver = r.medal_shipped_at ?? r.medal_picked_up_at;
    const tracksMedal =
      Boolean(handedOver) ||
      (r.racing && ev.mails_medals && result !== "disqualified");
    const medalPending = tracksMedal && !handedOver;
    const mailedMedal =
      Boolean(r.medal_shipped_at) || (medalPending && r.medal_by_mail);
    // The children's medals paid for, and those still to leave.
    const kidMedals = r.children.filter(
      (c) => c.cancelled_at === null && c.medal_by_mail,
    );
    const kidsDue = kidMedals.some((c) => c.medal_shipped_at === null);

    if (r.ships_by_mail || r.shirts_by_mail || mailedMedal || kidMedals.length > 0) {
      const raceOver = ev.last_day !== null && ev.last_day < today;
      // The same rule as `medal_earned()` for the mail.
      const finished = ev.accepts_results ? result === "accepted" : raceOver;
      const medalDue = medalPending && r.medal_by_mail;
      // As `mark_shipment_shipped()` has it: the children's medals go with
      // the adult's, or once the race is over.
      const kidsWaiting = kidsDue && !raceOver && !(medalDue && finished);
      out.push({
        ...base,
        kind: "shipment",
        kit: r.ships_by_mail,
        shirts: r.shirts_by_mail,
        medal: mailedMedal,
        childMedals: kidMedals.length,
        status: medalDue
          ? finished
            ? "preparing"
            : "waiting"
          : kidsWaiting
            ? "waiting"
            : kidsDue
              ? "preparing"
              : r.shipped_at
                ? "shipped"
                : "preparing",
        waitingFor: medalDue
          ? finished
            ? null
            : ev.accepts_results
              ? "result"
              : "raceDay"
          : kidsWaiting
            ? "raceDay"
            : null,
        shippedAt: r.shipped_at,
        tracking: r.shipping_tracking,
        pickedUpAt: null,
        medalPending: medalDue,
        paidMail: r.ships_by_mail,
        medalByMail: mailedMedal,
        address: r.mailing_address,
      });
    }

    if (tracksMedal && !mailedMedal) {
      out.push({
        ...base,
        kind: "pickup",
        kit: false,
        shirts: false,
        medal: true,
        childMedals: 0,
        status: r.medal_picked_up_at ? "pickedUp" : "pickup",
        waitingFor: null,
        shippedAt: null,
        tracking: null,
        pickedUpAt: r.medal_picked_up_at,
        medalPending,
        paidMail: r.ships_by_mail,
        medalByMail: false,
        address: r.mailing_address,
      });
    }
    return out;
  });

  const done = (i: MailItem) => i.status === "shipped" || i.status === "pickedUp";
  const rank = (i: MailItem) =>
    done(i) ? 2 : i.kind === "shipment" && !i.address ? 0 : 1;
  return items.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (done(a) && done(b)
        ? (b.shippedAt ?? b.pickedUpAt ?? "").localeCompare(a.shippedAt ?? a.pickedUpAt ?? "")
        : (a.eventDate ?? "").localeCompare(b.eventDate ?? "")),
  );
}

/**
 * Upcoming and ongoing races organizers published, soonest first: the first
 * `limit` of them, or only those with these `slugs`. One or the other —
 * every upcoming race is a lot of rows for a page that shows a few.
 */
export async function listPublishedEvents(
  locale: Locale,
  only: { limit: number } | { slugs: string[] },
): Promise<RunningEvent[]> {
  const [rows, t] = await Promise.all([
    selectEvents({ from: todayIso(), ...only }),
    getTranslator(locale),
  ]);
  const counts = await registrationCounts(rows.map((r) => r.id));
  return rows.map((r) => toEvent(r, counts, locale, t));
}

/**
 * Races already run that their organizers marked sold out, newest first:
 * references that keep the home page from looking empty at launch.
 */
export async function listPastSoldOutEvents(
  locale: Locale,
  limit: number,
): Promise<RunningEvent[]> {
  const [rows, t] = await Promise.all([
    selectEvents({ soldOutBefore: todayIso(), limit }),
    getTranslator(locale),
  ]);
  const counts = await registrationCounts(rows.map((r) => r.id));
  return rows.map((r) => toEvent(r, counts, locale, t));
}

/**
 * One page of the /events search: `search_events()` filters, sorts and picks
 * the ids, then the rows are read and put back in its order. An empty page
 * on any failure, like the rest of the listing.
 */
export async function searchEvents(
  search: EventSearch,
  offset: number,
  locale: Locale,
): Promise<EventPage> {
  const empty = { events: [], total: 0 };
  if (!hasSupabaseEnv()) return empty;

  const today = todayIso();
  let until: string | undefined;
  if (search.withinDays !== undefined) until = addDays(today, search.withinDays);
  const some = <T>(list: T[]) => (list.length ? list : undefined);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("search_events", {
    p_today: today,
    p_query: search.query.trim() || undefined,
    p_distances: some(search.distances),
    p_types: some(search.types),
    p_difficulties: some(search.difficulties),
    p_statuses: some(search.statuses),
    p_max_price: search.maxPrice,
    p_until: until,
    p_sort: search.sort,
    p_limit: EVENTS_PAGE_SIZE,
    p_offset: offset,
  });
  if (error) {
    console.error("search_events() failed:", error.message);
    return empty;
  }

  const ids = (data ?? []).map((r) => r.id);
  const total = Number(data?.[0]?.total ?? 0);
  if (ids.length === 0) return { events: [], total };

  const [rows, t, counts] = await Promise.all([
    selectEvents({ ids }),
    getTranslator(locale),
    registrationCounts(ids),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    events: ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [toEvent(row, counts, locale, t)] : [];
    }),
    total,
  };
}

/**
 * One race and the organizer behind it, or null. Translates for `locale`
 * rather than the URL's, so route handlers — which have no root params — can
 * call it too.
 */
export const findEvent = cache(async function findEvent(
  slug: string,
  locale: Locale,
): Promise<{ event: RunningEvent; organizer: Organizer } | null> {
  const [rows, t] = await Promise.all([
    selectEvents({ slug }),
    getTranslator(locale),
  ]);
  const row = rows[0];
  if (!row) return null;

  const counts = await registrationCounts([row.id]);
  return {
    event: toEvent(row, counts, locale, t),
    organizer: toOrganizer(row),
  };
});

/**
 * Every published race, past ones included: their pages stay up. Two
 * columns, read as a visitor would — no session, so the sitemap that asks
 * can be cached rather than rebuilt on every crawl.
 */
export async function listPublishedSlugs(): Promise<
  { slug: string; updatedAt: string }[]
> {
  if (!hasSupabaseEnv()) return [];
  const { url, anonKey } = supabaseEnv();
  const supabase = createBareClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await selectAll((from, to) =>
    supabase
      .from("events")
      .select("slug, updated_at")
      .eq("status", "published")
      .order("id")
      .range(from, to),
  );
  if (error) return [];
  return data.map((r) => ({ slug: r.slug, updatedAt: r.updated_at }));
}
