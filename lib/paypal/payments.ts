import "server-only";
import {
  schedulePaymentRefundedEmail,
  type RefundReason,
} from "@/lib/email/payment-refunded";
import { scheduleRegistrationEmail } from "@/lib/email/registration-confirmed";
import { paymentCode } from "@/lib/ath-movil/config";
import { logCritical } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/lib/supabase/database.types";
import {
  PayPalApiError,
  captureOf,
  captureOrder,
  createOrder,
  getOrder,
  refundCapture,
  type Capture,
} from "./api";
import { fromPayPalAmount, getPayPalConfig, type PayPalConfig } from "./config";

/**
 * Paying with PayPal, and turning that payment into a confirmed sign-up. See
 * `supabase/migrations/20261224120100_paypal_payments.sql` for the table.
 *
 * `startPayPalOrder` opens an order for the held sign-up's amount; PayPal's
 * button in the browser shows it to the runner, who approves it in PayPal's
 * window. Nothing is charged until we *capture* it, and `syncPayPalOrder` is
 * the one way an order moves: it asks PayPal where the order stands and does
 * the next thing — captures it once approved, confirms the sign-up once the
 * money is in, refunds it when it cannot become one, records it as voided or
 * failed. The payment step calls it from the button's `onApprove`, the
 * webhook when PayPal reports, the register page when the runner comes back,
 * and the sweep cron each minute; any of them may get there first, and each
 * step is claimed in the database so it happens once.
 *
 * Because capturing is ours to do, the sign-up is looked at first: an order
 * for a sign-up already paid another way, cancelled, waiting on an
 * ATH Móvil review, or repriced since is voided and never charged. What can
 * only be known inside the confirming transaction — the race filled up while
 * the hold had lapsed, registration closed — is refunded after the capture,
 * as `settlePayment()` does for cards, and the runner is emailed. A refund
 * that fails is logged as CRITICAL and retried by the sweep.
 *
 * Nothing here trusts what a caller says about an order: only what PayPal
 * answers.
 */

type Order = Tables<"paypal_orders">;
type Registration = Tables<"registrations">;

/** Where an order ended up, as the payment step needs to know it. */
export type PayPalOutcome =
  /** Opened, and not yet approved by the runner. */
  | { state: "waiting" }
  /** Being captured right now, or captured and still clearing at PayPal. */
  | { state: "processing" }
  /** The sign-up is confirmed: by this order or, if `duplicate`, another payment. */
  | { state: "confirmed"; registration: Registration; duplicate?: boolean }
  /**
   * No money moved: the order was voided, PayPal declined it, or it expired.
   * `error`, a key under `register.errors`, says why when the runner should
   * hear it.
   */
  | { state: "ended"; error?: string }
  /**
   * Paid, but it could not become a sign-up. `error` is a key under
   * `register.errors`; the money is back with the runner, or on its way when
   * `refundPending`.
   */
  | { state: "refunded"; error: string; refundPending?: boolean }
  /** Paid, and it confirmed a sign-up that has since been cancelled. */
  | { state: "cancelled" }
  /** PayPal or the database did not answer; ask again later. */
  | { state: "unknown" };

/** How long a claim to capture or refund holds before another caller may retry. */
const CLAIM_MS = 60_000;
/** PayPal keeps an unapproved order this long; after it, stop asking about it. */
const ORDER_LIFETIME_MS = 6 * 60 * 60_000;

/**
 * `confirm_paypal_payment()` errors that mean the money has to go back, and
 * the reason the runner's email gives.
 */
const REFUNDABLE = new Map<string, RefundReason>([
  ["registrationMissing", "registrationMissing"],
  ["amountMismatch", "amountMismatch"],
  ["soldOut", "soldOut"],
  ["paymentUnderReview", "paymentUnderReview"],
  ["registrationClosed", "registrationClosed"],
  ["eventUnavailable", "registrationClosed"],
]);

/** Refund reasons the runner is shown by their own key; the rest are `paymentRefunded`. */
const SHOWN_AS_IS = new Set<string>(["soldOut", "registrationClosed"]);

function shownError(reason: string | null): string {
  if (reason === "registrationCancelled") return "registrationCancelledRefunded";
  return reason && SHOWN_AS_IS.has(reason) ? reason : "paymentRefunded";
}

function errorText(err: unknown): string {
  if (err instanceof PayPalApiError) return `${err.issue ?? err.httpStatus}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

const OPEN_FILTER =
  "status.in.(created,capturing,pending),and(status.eq.completed,settled_at.is.null)";

// ---------------------------------------------------------------------------
// Starting

export type StartResult =
  | { ok: true; orderId: string }
  /** An earlier payment for this sign-up went through: it is confirmed. */
  | { ok: true; confirmed: Registration }
  | { ok: false; error: string };

/**
 * Open a PayPal order for the runner's held sign-up. The caller has checked
 * who the runner is; the sign-up must be theirs.
 */
export async function startPayPalOrder({
  registrationId,
  runnerId,
  locale,
}: {
  registrationId: string;
  runnerId: string;
  locale: string;
}): Promise<StartResult> {
  const config = getPayPalConfig();
  if (!config) return { ok: false, error: "paymentsUnavailable" };

  const admin = createAdminClient();
  const { data: reg } = await admin
    .from("registrations")
    .select("*")
    .eq("id", registrationId)
    .eq("runner_id", runnerId)
    .maybeSingle();
  if (!reg || reg.status === "cancelled") return { ok: false, error: "registrationFailed" };
  if (reg.status === "confirmed") return { ok: true, confirmed: reg };
  if (reg.payment_submitted_at) return { ok: false, error: "paymentUnderReview" };

  const { data: event } = await admin
    .from("events")
    .select("name, status, accepts_card_payments")
    .eq("id", reg.event_id)
    .maybeSingle();
  if (!event || event.status !== "published") return { ok: false, error: "eventUnavailable" };
  // PayPal pays into the platform's account, as a card does: the organizer's
  // switch for card payments covers it.
  if (!event.accepts_card_payments) return { ok: false, error: "paymentsUnavailable" };

  // One order at a time: settle or void what an earlier attempt left.
  const earlier = await closeOpenPayPalOrders(reg.id);
  if (earlier.state === "confirmed") return { ok: true, confirmed: earlier.registration };
  if (earlier.state === "busy") return { ok: false, error: "paymentProcessing" };

  const amount = Number(reg.amount);
  let orderId: string;
  try {
    const order = await createOrder(config, {
      registrationId: reg.id,
      amount,
      description: `${event.name} · ${paymentCode(reg.id)}`,
      locale: locale === "es" ? "es-US" : "en-US",
      // A fresh order each time: the earlier ones were just voided.
      requestId: crypto.randomUUID(),
    });
    orderId = order.id;
  } catch (err) {
    console.error(`Opening a PayPal order for ${reg.id} failed:`, errorText(err));
    return { ok: false, error: "paymentPayPalFailed" };
  }

  const { error } = await admin.from("paypal_orders").insert({
    order_id: orderId,
    registration_id: reg.id,
    event_id: reg.event_id,
    runner_id: reg.runner_id,
    email: reg.email,
    amount,
  });
  if (error) {
    // Unrecorded, it is never captured: approving it charges nothing.
    console.error(`Recording PayPal order ${orderId} failed:`, error.message);
    return { ok: false, error: "registrationFailed" };
  }

  return { ok: true, orderId };
}

// ---------------------------------------------------------------------------
// Following an order

async function load(orderId: string): Promise<Order | null> {
  const { data, error } = await createAdminClient()
    .from("paypal_orders")
    .select("*")
    .eq("order_id", orderId)
    .maybeSingle();
  if (error) console.error(`Reading PayPal order ${orderId} failed:`, error.message);
  return data;
}

/** Record that no money moved and none will: only an uncaptured order can end. */
async function end(
  row: Order,
  status: "voided" | "failed",
  error?: string,
): Promise<PayPalOutcome> {
  await createAdminClient()
    .from("paypal_orders")
    .update({ status, capturing_at: null })
    .eq("order_id", row.order_id)
    .in("status", ["created", "capturing"]);
  return { state: "ended", error };
}

/** Record what PayPal says was captured, then confirm the sign-up. */
async function complete(row: Order, capture: Capture): Promise<PayPalOutcome> {
  const { data, error } = await createAdminClient()
    .from("paypal_orders")
    .update({
      status: "completed",
      capture_id: capture.id,
      paid_total: fromPayPalAmount(capture.amount?.value),
      completed_at: new Date().toISOString(),
      capturing_at: null,
    })
    .eq("order_id", row.order_id)
    .neq("status", "completed")
    .select("*")
    .maybeSingle();
  if (error) {
    console.error(`Recording PayPal order ${row.order_id} as paid failed:`, error.message);
    return { state: "unknown" };
  }
  // Someone else recorded it first: theirs is the row to settle.
  return settle(data ?? (await load(row.order_id)) ?? row);
}

/** Captured, but PayPal is still clearing the money. Its webhook says when. */
async function clearing(row: Order, capture: Capture): Promise<PayPalOutcome> {
  await createAdminClient()
    .from("paypal_orders")
    .update({ status: "pending", capture_id: capture.id, capturing_at: null })
    .eq("order_id", row.order_id)
    .in("status", ["created", "capturing"]);
  return { state: "processing" };
}

/** Where a capture's status leads. */
function afterCapture(row: Order, capture: Capture): Promise<PayPalOutcome> {
  switch (capture.status) {
    case "COMPLETED":
      return complete(row, capture);
    case "PENDING":
      return clearing(row, capture);
    case "DECLINED":
    case "FAILED":
      return end(row, "failed", "paymentPayPalDeclined");
    default:
      // REFUNDED, PARTIALLY_REFUNDED: it was completed once. Record it as
      // such; settling then finds what became of the sign-up.
      return complete(row, capture);
  }
}

/**
 * Bring an order up to date with PayPal and do whatever comes next. Safe to
 * call from anywhere, any number of times.
 */
export async function syncPayPalOrder(orderId: string): Promise<PayPalOutcome> {
  const row = await load(orderId);
  if (!row) return { state: "unknown" };
  if (row.status === "completed") return settle(row);
  if (row.status === "voided" || row.status === "failed") return { state: "ended" };

  const config = getPayPalConfig();
  if (!config) return { state: "unknown" };

  const stale = row.capturing_at
    ? Date.now() - new Date(row.capturing_at).getTime() > CLAIM_MS
    : true;
  if (row.status === "capturing" && !stale) return { state: "processing" };

  let order;
  try {
    order = await getOrder(config, row.order_id);
  } catch (err) {
    if (err instanceof PayPalApiError && err.httpStatus === 404) {
      // PayPal forgot it: an order never approved expires.
      return end(row, "failed");
    }
    console.error(`Looking up PayPal order ${row.order_id} failed:`, errorText(err));
    return { state: "unknown" };
  }

  const capture = captureOf(order);
  if (capture) return afterCapture(row, capture);

  switch (order.status) {
    case "APPROVED":
      // Only an order still open here is ours to capture; one captured and
      // clearing came back with its capture above.
      return row.status === "pending" ? { state: "processing" } : captureApproved(config, row);
    case "VOIDED":
      return end(row, "failed");
    default: {
      // CREATED, PAYER_ACTION_REQUIRED: the runner has not approved it.
      const age = Date.now() - new Date(row.created_at).getTime();
      return age > ORDER_LIFETIME_MS ? end(row, "failed") : { state: "waiting" };
    }
  }
}

/**
 * The runner approved it: look at the sign-up, then take the money. Claimed
 * first, so an order is captured once however many callers see it approved
 * at the same moment; a claim older than a minute is taken to have died with
 * its caller. PayPal's request id makes a second capture a replay as well.
 */
async function captureApproved(config: PayPalConfig, row: Order): Promise<PayPalOutcome> {
  const admin = createAdminClient();
  const staleAt = new Date(Date.now() - CLAIM_MS).toISOString();
  const { data: claimed } = await admin
    .from("paypal_orders")
    .update({ status: "capturing", capturing_at: new Date().toISOString() })
    .eq("order_id", row.order_id)
    .or(`status.eq.created,and(status.eq.capturing,capturing_at.lt.${staleAt})`)
    .select("*")
    .maybeSingle();
  if (!claimed) return { state: "processing" };

  const refused = await refuseCapture(claimed);
  if (refused) return refused;

  try {
    const captured = await captureOrder(config, claimed.order_id);
    const capture = captureOf(captured);
    if (capture) return afterCapture(claimed, capture);
  } catch (err) {
    if (err instanceof PayPalApiError && err.issue === "INSTRUMENT_DECLINED") {
      // The runner's funding source was turned down. A new order lets them
      // pick another in PayPal's window.
      return end(claimed, "failed", "paymentPayPalDeclined");
    }
    console.error(`Capturing PayPal order ${claimed.order_id} failed:`, errorText(err));
  }

  // Not captured by this call — or captured with the answer lost. Read where
  // it stands before letting go of the claim.
  try {
    const order = await getOrder(config, claimed.order_id);
    const capture = captureOf(order);
    if (capture) return afterCapture(claimed, capture);
    if (order.status === "VOIDED") return end(claimed, "failed");
  } catch {
    // Left for the next caller.
  }
  await admin
    .from("paypal_orders")
    .update({ status: "created", capturing_at: null })
    .eq("order_id", claimed.order_id)
    .eq("status", "capturing");
  return { state: "unknown" };
}

/**
 * Why this order must not be captured, as the outcome to report; null when
 * the sign-up can take it. Only what the sign-up's own row says: the checks
 * that need the event lock are `confirm_paypal_payment()`'s, after capture.
 */
async function refuseCapture(row: Order): Promise<PayPalOutcome | null> {
  if (!row.registration_id) return end(row, "voided", "registrationFailed");
  const { data: reg, error } = await createAdminClient()
    .from("registrations")
    .select("*")
    .eq("id", row.registration_id)
    .maybeSingle();
  if (error) {
    await createAdminClient()
      .from("paypal_orders")
      .update({ status: "created", capturing_at: null })
      .eq("order_id", row.order_id)
      .eq("status", "capturing");
    return { state: "unknown" };
  }
  if (!reg) return end(row, "voided", "registrationFailed");
  // Paid another way first — a card in another tab, ATH Móvil: nothing to
  // charge, and nothing to refund.
  if (reg.status === "confirmed") {
    await end(row, "voided");
    return { state: "confirmed", registration: reg };
  }
  if (reg.status === "cancelled") return end(row, "voided", "registrationCancelled");
  if (reg.payment_submitted_at) return end(row, "voided", "paymentUnderReview");
  if (Math.round(Number(reg.amount) * 100) !== Math.round(Number(row.amount) * 100)) {
    // Repriced in another tab since this order was opened.
    return end(row, "voided", "paymentPayPalRepriced");
  }
  return null;
}

// ---------------------------------------------------------------------------
// Settling a completed order

async function settle(row: Order): Promise<PayPalOutcome> {
  const admin = createAdminClient();
  // Already found to be money to give back.
  if (row.refund_reason) {
    const done = row.refunded_at !== null || (await refund(row, row.refund_reason as RefundReason));
    if (row.refund_reason === "duplicate" && row.registration_id) {
      const { data: reg } = await admin
        .from("registrations")
        .select("*")
        .eq("id", row.registration_id)
        .maybeSingle();
      if (reg?.status === "confirmed") {
        return { state: "confirmed", registration: reg, duplicate: true };
      }
    }
    return { state: "refunded", error: shownError(row.refund_reason), refundPending: !done };
  }

  const { data, error } = await admin.rpc("confirm_paypal_payment", {
    p_order_id: row.order_id,
  });

  if (error || !data) {
    const key = error?.code === "P0001" ? error.message : "";
    const reason = REFUNDABLE.get(key);
    if (reason) {
      const done = await refund(row, reason);
      return { state: "refunded", error: shownError(reason), refundPending: !done };
    }
    console.error(`Confirming PayPal order ${row.order_id} failed:`, error?.message);
    return { state: "unknown" };
  }

  const confirmedIt = data.paypal_order_id === row.order_id;

  // Confirmed by this order, then taken off the race by the organizer:
  // whether it is refunded is a person's call, made in PayPal.
  if (confirmedIt && data.status === "cancelled") return { state: "cancelled" };

  // Confirmed by another payment and cancelled since: this one pays for a
  // spot the runner no longer has.
  if (data.status === "cancelled") {
    const done = await refund(row, "registrationCancelled");
    return { state: "refunded", error: "registrationCancelledRefunded", refundPending: !done };
  }

  // Confirmed by a card or ATH Móvil while this one was being captured: a
  // second payment. The sign-up itself is fine.
  if (!confirmedIt) {
    await refund(row, "duplicate");
    return { state: "confirmed", registration: data, duplicate: true };
  }

  await scheduleRegistrationEmail(data);
  return { state: "confirmed", registration: data };
}

/**
 * Give a completed order back in full and tell the runner. Records why
 * first, so a refund that fails is retried by the sweep; claims the attempt,
 * so two callers cannot both send one. Resolves true once PayPal took it.
 */
async function refund(row: Order, reason: RefundReason): Promise<boolean> {
  const admin = createAdminClient();
  if (!row.refund_reason) {
    await admin
      .from("paypal_orders")
      .update({ refund_reason: reason, settled_at: new Date().toISOString() })
      .eq("order_id", row.order_id)
      .is("refund_reason", null);
  }
  if (row.refunded_at) return true;

  const staleAt = new Date(Date.now() - 2 * CLAIM_MS).toISOString();
  const { data: claimed } = await admin
    .from("paypal_orders")
    .update({ refunding_at: new Date().toISOString() })
    .eq("order_id", row.order_id)
    .is("refunded_at", null)
    .or(`refunding_at.is.null,refunding_at.lt.${staleAt}`)
    .select("*")
    .maybeSingle();
  if (!claimed) {
    const now = await load(row.order_id);
    return Boolean(now?.refunded_at);
  }

  const amount = Number(claimed.paid_total ?? claimed.amount);
  const failed = (error: string) => {
    logCritical("PAYPAL_REFUND_FAILED", "A PayPal refund failed; the runner is still charged.", {
      orderId: claimed.order_id,
      captureId: claimed.capture_id,
      registration: claimed.registration_id,
      amount,
      reason,
      error,
    });
    return admin
      .from("paypal_orders")
      .update({ refunding_at: null })
      .eq("order_id", claimed.order_id)
      .then(() => false);
  };
  const config = getPayPalConfig();
  if (!config) return failed("PayPal is not configured.");
  if (!claimed.capture_id) return failed("The order has no capture on file.");

  let refundId: string;
  try {
    const result = await refundCapture(
      config,
      claimed.capture_id,
      claimed.registration_id
        ? `Neons Running ${paymentCode(claimed.registration_id)}`
        : "Neons Running",
    );
    if (result.status === "FAILED" || result.status === "CANCELLED") {
      return failed(`PayPal answered the refund with ${result.status}.`);
    }
    refundId = result.id;
  } catch (err) {
    // Given back already — by hand in PayPal, or by an earlier call whose
    // record was lost. The runner has their money.
    if (err instanceof PayPalApiError && err.issue === "CAPTURE_FULLY_REFUNDED") {
      refundId = "";
    } else {
      return failed(errorText(err));
    }
  }

  const { error } = await admin
    .from("paypal_orders")
    .update({
      refunded_at: new Date().toISOString(),
      refund_id: refundId || null,
      refunding_at: null,
    })
    .eq("order_id", claimed.order_id);
  if (error) {
    // The money is back; only our record of it is missing. PayPal's request
    // id makes the sweep's retry a replay, not a second refund.
    console.error(`Recording the refund of ${claimed.order_id} failed:`, error.message);
  }

  if (refundId) {
    await schedulePaymentRefundedEmail(
      {
        id: claimed.order_id,
        email: claimed.email,
        eventId: claimed.event_id,
        runnerId: claimed.runner_id,
        amount,
      },
      reason,
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// Callers other than the payment step

/**
 * Before another order is opened, or the runner pays by ATH Móvil: settle
 * what was paid, and void every order not yet captured so approving it later
 * charges nothing. `busy`: one is being captured right now.
 *
 * An order captured and still clearing at PayPal is left to clear; should it
 * land after the runner paid another way, it is refunded as a duplicate.
 */
export async function closeOpenPayPalOrders(
  registrationId: string,
): Promise<{ state: "clear" } | { state: "busy" } | { state: "confirmed"; registration: Registration }> {
  // With PayPal off there are no orders to close, and nothing to ask about.
  if (!getPayPalConfig()) return { state: "clear" };
  const { data: rows } = await createAdminClient()
    .from("paypal_orders")
    .select("*")
    .eq("registration_id", registrationId)
    .or(OPEN_FILTER);

  let busy = false;
  for (const row of rows ?? []) {
    if (row.status === "completed") {
      const outcome = await settle(row);
      if (outcome.state === "confirmed") {
        return { state: "confirmed", registration: outcome.registration };
      }
      continue;
    }
    if (row.status === "pending") continue;

    const staleAt = new Date(Date.now() - CLAIM_MS).toISOString();
    const { data: voided } = await createAdminClient()
      .from("paypal_orders")
      .update({ status: "voided", capturing_at: null })
      .eq("order_id", row.order_id)
      .or(`status.eq.created,and(status.eq.capturing,capturing_at.lt.${staleAt})`)
      .select("order_id");
    // Not voided: a capture claimed it a moment ago.
    if (!voided?.length) busy = true;
  }
  return busy ? { state: "busy" } : { state: "clear" };
}

/**
 * Bring the runner's orders for this race up to date: they approved in
 * PayPal's window and closed the tab before the page heard back, then came
 * back. Quiet on every failure.
 */
export async function reconcilePayPalOrders(runnerId: string, eventId: string): Promise<void> {
  if (!getPayPalConfig()) return;
  const since = new Date(Date.now() - ORDER_LIFETIME_MS).toISOString();
  const { data: rows } = await createAdminClient()
    .from("paypal_orders")
    .select("order_id")
    .eq("runner_id", runnerId)
    .eq("event_id", eventId)
    .or(OPEN_FILTER)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(3);
  for (const row of rows ?? []) {
    await syncPayPalOrder(row.order_id).catch((err) =>
      console.error(`Reconciling PayPal order ${row.order_id} failed:`, err),
    );
  }
}

/**
 * The cron's pass: every order being captured, clearing, unsettled, or owed
 * a refund, oldest first. Orders only opened are left alone: approving one
 * reaches us through the page or the webhook. Returns how many were looked at.
 */
export async function sweepPayPalOrders(limit = 25): Promise<number> {
  const { data: rows, error } = await createAdminClient()
    .from("paypal_orders")
    .select("order_id")
    .or(
      "status.in.(capturing,pending)," +
        "and(status.eq.completed,settled_at.is.null)," +
        "and(refund_reason.not.is.null,refunded_at.is.null)",
    )
    .order("created_at")
    .limit(limit);
  if (error) throw new Error(error.message);
  for (const row of rows ?? []) {
    await syncPayPalOrder(row.order_id).catch((err) =>
      console.error(`Sweeping PayPal order ${row.order_id} failed:`, err),
    );
  }
  return rows?.length ?? 0;
}
