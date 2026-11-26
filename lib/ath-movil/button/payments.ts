import "server-only";
import {
  schedulePaymentRefundedEmail,
  type RefundReason,
} from "@/lib/email/payment-refunded";
import { scheduleRegistrationEmail } from "@/lib/email/registration-confirmed";
import { logCritical } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/lib/supabase/database.types";
import {
  BUTTON_TIMEOUT_SECONDS,
  athMovilPhone,
  buttonTakes,
  paymentCode,
} from "../config";
import {
  AthMovilApiError,
  authorize,
  cancelPayment,
  createPayment,
  findPayment,
  refundPayment,
  type EcommercePayment,
} from "./api";

/**
 * Paying ATH Móvil through the Payment Button API, and turning that payment
 * into a confirmed sign-up. See `supabase/migrations/
 * 20261223120000_ath_movil_payment_button.sql` for the tables.
 *
 * `startButtonPayment` opens the payment and ATH Móvil pushes it to the
 * runner's phone. From then on `syncButtonPayment` is the one way a payment
 * moves: it asks ATH Móvil where the payment stands and does the next thing
 * — authorizes it once the runner approved it, confirms the sign-up once it
 * is completed, refunds it when it cannot become one, records it as
 * cancelled or expired. The payment step calls it every few seconds while
 * the runner approves, the webhook when ATH Móvil reports, the register page
 * when the runner comes back, and the sweep cron each minute; any of them may
 * get there first, and each step is claimed in the database so it happens
 * once.
 *
 * A completed payment that cannot become a sign-up — sold out, closed,
 * repriced, a hand-sent payment already waiting for review, a duplicate — is
 * refunded through the API, as `settlePayment()` does for cards, and the
 * runner is emailed. A refund that fails is logged as CRITICAL and retried by
 * the sweep.
 *
 * Nothing here trusts what a caller says about a payment: only what
 * ATH Móvil answers, asked with the account's own keys.
 */

type Payment = Tables<"ath_movil_button_payments">;
type Registration = Tables<"registrations">;

/** Where a payment ended up, as the payment step needs to know it. */
export type ButtonOutcome =
  /** Waiting for the runner to approve it in their app. */
  | { state: "waiting"; expiresAt: string }
  /** The sign-up is confirmed; by this payment or, if `duplicate`, another. */
  | { state: "confirmed"; registration: Registration; duplicate?: boolean }
  /** Turned down, timed out, or withdrawn: no money moved. */
  | { state: "ended"; reason: "cancelled" | "expired" | "failed" }
  /**
   * Paid, but it could not become a sign-up. `error` is a key under
   * `register.errors`; the money is back with the runner, or on its way
   * when `refundPending`.
   */
  | { state: "refunded"; error: string; refundPending?: boolean }
  /** Paid, and it confirmed a sign-up that has since been cancelled. */
  | { state: "cancelled" }
  /** ATH Móvil or the database did not answer; ask again later. */
  | { state: "unknown" };

const IN_FLIGHT = ["open", "confirm", "authorizing"] as const;

/** How long a claim to authorize or refund holds before another caller may retry. */
const CLAIM_MS = 60_000;
/** After this long past its expiry, a payment ATH Móvil still will not describe is given up. */
const GIVE_UP_MS = 60 * 60_000;

/**
 * `confirm_ath_movil_button_payment()` errors that mean the money has to go
 * back, and the reason the runner's email gives.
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
  if (err instanceof AthMovilApiError) return `${err.code ?? err.httpStatus}: ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Keys

export type AccountKeys = { publicToken: string; privateToken: string };

/** The account's Payment Button keys, or null without them. Service role. */
export async function getAccountKeys(accountId: string): Promise<AccountKeys | null> {
  const { data, error } = await createAdminClient()
    .from("ath_movil_account_keys")
    .select("public_token, private_token")
    .eq("account_id", accountId)
    .maybeSingle();
  if (error) {
    console.error(`Reading the keys of ATH Móvil account ${accountId} failed:`, error.message);
    return null;
  }
  return data ? { publicToken: data.public_token, privateToken: data.private_token } : null;
}

// ---------------------------------------------------------------------------
// Starting

export type StartResult =
  | { ok: true; ecommerceId: string; expiresAt: string }
  /** An earlier payment for this sign-up went through: it is confirmed. */
  | { ok: true; confirmed: Registration }
  /**
   * The Payment Button cannot take this one: the runner pays by hand.
   * `error` is a key under `register.errors` when there is something to say.
   */
  | { ok: false; fallback: true; error?: string }
  | { ok: false; fallback?: false; error: string };

/**
 * Push a payment for the runner's held sign-up to their phone. The caller has
 * checked who the runner is; the sign-up must be theirs.
 */
export async function startButtonPayment({
  registrationId,
  runnerId,
  phone,
}: {
  registrationId: string;
  runnerId: string;
  phone: string;
}): Promise<StartResult> {
  const phoneNumber = athMovilPhone(phone);
  if (!phoneNumber) return { ok: false, error: "athMovilPhoneInvalid" };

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
    .select("name, ath_movil_account_id")
    .eq("id", reg.event_id)
    .maybeSingle();
  const { data: account } = event?.ath_movil_account_id
    ? await admin
        .from("ath_movil_accounts")
        .select("id, active, button_enabled")
        .eq("id", event.ath_movil_account_id)
        .maybeSingle()
    : { data: null };
  if (!event || !account?.active) return { ok: false, error: "paymentsUnavailable" };

  const amount = Number(reg.amount);
  if (!account.button_enabled || !buttonTakes(amount)) return { ok: false, fallback: true };
  const keys = await getAccountKeys(account.id);
  if (!keys) return { ok: false, fallback: true };

  // One payment at a time: settle or withdraw what an earlier attempt left.
  const earlier = await closeOpenButtonPayments(reg.id);
  if (earlier.state === "confirmed") return { ok: true, confirmed: earlier.registration };
  if (earlier.state === "busy") return { ok: false, error: "paymentProcessing" };

  let opened: { ecommerceId: string; authToken: string };
  try {
    opened = await createPayment({
      publicToken: keys.publicToken,
      total: amount,
      phoneNumber,
      timeoutSeconds: BUTTON_TIMEOUT_SECONDS,
      metadata1: paymentCode(reg.id),
      metadata2: reg.id,
      item: { name: event.name, description: paymentCode(reg.id) },
    });
  } catch (err) {
    console.error(`Opening an ATH Móvil payment for ${reg.id} failed:`, errorText(err));
    return { ok: false, fallback: true, error: "athMovilButtonFailed" };
  }

  const expiresAt = new Date(Date.now() + BUTTON_TIMEOUT_SECONDS * 1000).toISOString();
  const { error } = await admin.from("ath_movil_button_payments").insert({
    ecommerce_id: opened.ecommerceId,
    registration_id: reg.id,
    event_id: reg.event_id,
    runner_id: reg.runner_id,
    email: reg.email,
    account_id: account.id,
    amount,
    auth_token: opened.authToken,
    expires_at: expiresAt,
  });
  if (error) {
    // Unrecorded, it could be paid with nothing to confirm: withdraw it.
    console.error(`Recording ATH Móvil payment ${opened.ecommerceId} failed:`, error.message);
    await cancelPayment({ ...opened, publicToken: keys.publicToken }).catch((err) =>
      console.error(`Withdrawing ATH Móvil payment ${opened.ecommerceId} failed:`, errorText(err)),
    );
    return { ok: false, error: "registrationFailed" };
  }

  return { ok: true, ecommerceId: opened.ecommerceId, expiresAt };
}

// ---------------------------------------------------------------------------
// Following a payment

async function load(ecommerceId: string): Promise<Payment | null> {
  const { data, error } = await createAdminClient()
    .from("ath_movil_button_payments")
    .select("*")
    .eq("ecommerce_id", ecommerceId)
    .maybeSingle();
  if (error) console.error(`Reading ATH Móvil payment ${ecommerceId} failed:`, error.message);
  return data;
}

/** Record that no money moved. Only an in-flight payment can end. */
async function end(
  row: Payment,
  reason: "cancelled" | "expired" | "failed",
): Promise<ButtonOutcome> {
  await createAdminClient()
    .from("ath_movil_button_payments")
    .update({ status: reason, authorizing_at: null })
    .eq("ecommerce_id", row.ecommerce_id)
    .in("status", [...IN_FLIGHT]);
  return { state: "ended", reason };
}

/** Record what ATH Móvil says was paid, then confirm the sign-up. */
async function complete(row: Payment, found: EcommercePayment): Promise<ButtonOutcome> {
  const { data, error } = await createAdminClient()
    .from("ath_movil_button_payments")
    .update({
      status: "completed",
      reference_number: found.referenceNumber || null,
      paid_total: Number(found.total),
      completed_at: new Date().toISOString(),
      authorizing_at: null,
    })
    .eq("ecommerce_id", row.ecommerce_id)
    .neq("status", "completed")
    .select("*")
    .maybeSingle();
  if (error) {
    console.error(`Recording ATH Móvil payment ${row.ecommerce_id} as paid failed:`, error.message);
    return { state: "unknown" };
  }
  // Someone else recorded it first: theirs is the row to settle.
  return settle(data ?? (await load(row.ecommerce_id)) ?? row);
}

/**
 * Bring a payment up to date with ATH Móvil and do whatever comes next. Safe
 * to call from anywhere, any number of times.
 */
export async function syncButtonPayment(ecommerceId: string): Promise<ButtonOutcome> {
  const row = await load(ecommerceId);
  if (!row) return { state: "unknown" };
  if (row.status === "completed") return settle(row);
  if (row.status === "cancelled" || row.status === "expired" || row.status === "failed") {
    return { state: "ended", reason: row.status };
  }

  const pastExpiry = Date.now() - new Date(row.expires_at).getTime();
  const keys = await getAccountKeys(row.account_id);
  if (!keys) {
    // The keys were taken off mid-payment: nothing can be asked any more.
    return pastExpiry > 0 ? end(row, "failed") : { state: "waiting", expiresAt: row.expires_at };
  }

  let found: EcommercePayment;
  try {
    found = await findPayment({
      publicToken: keys.publicToken,
      ecommerceId: row.ecommerce_id,
      authToken: row.auth_token,
    });
  } catch (err) {
    console.error(`Looking up ATH Móvil payment ${row.ecommerce_id} failed:`, errorText(err));
    if (pastExpiry > GIVE_UP_MS) {
      // Approved and maybe paid, but never confirmed here: someone has to look.
      if (row.status !== "open") {
        logCritical(
          "ATH_MOVIL_PAYMENT_STUCK",
          "An approved ATH Móvil payment could not be looked up; check it in ATH Business.",
          { ecommerceId: row.ecommerce_id, registration: row.registration_id },
        );
      }
      return end(row, "failed");
    }
    return { state: "unknown" };
  }

  switch (found.ecommerceStatus) {
    case "COMPLETED":
      return complete(row, found);
    case "CANCEL":
      return end(row, pastExpiry > 0 ? "expired" : "cancelled");
    case "CONFIRM":
      return authorizeApproved(row, keys);
    default:
      // OPEN: still on the runner's phone. ATH Móvil cancels it at its
      // timeout; withdraw it ourselves if it lingers past that.
      if (pastExpiry > CLAIM_MS) {
        await cancelPayment({
          publicToken: keys.publicToken,
          ecommerceId: row.ecommerce_id,
          authToken: row.auth_token,
        }).catch(() => {});
        return end(row, "expired");
      }
      return { state: "waiting", expiresAt: row.expires_at };
  }
}

/**
 * The runner approved it: take the money. Claimed first, so a payment is
 * authorized once however many callers see it approved at the same moment; a
 * claim older than a minute is taken to have died with its caller.
 */
async function authorizeApproved(row: Payment, keys: AccountKeys): Promise<ButtonOutcome> {
  const admin = createAdminClient();
  const stale = new Date(Date.now() - CLAIM_MS).toISOString();
  const { data: claimed } = await admin
    .from("ath_movil_button_payments")
    .update({ status: "authorizing", authorizing_at: new Date().toISOString() })
    .eq("ecommerce_id", row.ecommerce_id)
    .or(`status.in.(open,confirm),and(status.eq.authorizing,authorizing_at.lt.${stale})`)
    .select("*")
    .maybeSingle();
  if (!claimed) return { state: "waiting", expiresAt: row.expires_at };

  try {
    const result = await authorize(claimed.auth_token);
    if (result.ecommerceStatus === "COMPLETED") return complete(claimed, result);
  } catch (err) {
    console.error(`Authorizing ATH Móvil payment ${row.ecommerce_id} failed:`, errorText(err));
  }

  // Not completed by this call. Perhaps by another; read where it stands.
  try {
    const found = await findPayment({
      publicToken: keys.publicToken,
      ecommerceId: row.ecommerce_id,
      authToken: row.auth_token,
    });
    if (found.ecommerceStatus === "COMPLETED") return complete(claimed, found);
    if (found.ecommerceStatus === "CANCEL") return end(claimed, "cancelled");
  } catch {
    // Left for the next caller.
  }
  await admin
    .from("ath_movil_button_payments")
    .update({ status: "confirm", authorizing_at: null })
    .eq("ecommerce_id", row.ecommerce_id)
    .eq("status", "authorizing");
  return { state: "waiting", expiresAt: row.expires_at };
}

// ---------------------------------------------------------------------------
// Settling a completed payment

async function settle(row: Payment): Promise<ButtonOutcome> {
  // Already found to be money to give back.
  const admin = createAdminClient();
  if (row.refund_reason) {
    const done = row.refunded_at !== null || (await refund(row, row.refund_reason as RefundReason));
    // A second payment: the sign-up the first one confirmed still stands.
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

  const { data, error } = await admin.rpc("confirm_ath_movil_button_payment", {
    p_ecommerce_id: row.ecommerce_id,
  });

  if (error || !data) {
    const key = error?.code === "P0001" ? error.message : "";
    const reason = REFUNDABLE.get(key);
    if (reason) {
      const done = await refund(row, reason);
      return { state: "refunded", error: shownError(reason), refundPending: !done };
    }
    console.error(`Confirming ATH Móvil payment ${row.ecommerce_id} failed:`, error?.message);
    return { state: "unknown" };
  }

  const confirmedIt = data.ath_movil_ecommerce_id === row.ecommerce_id;

  // Confirmed by this payment, then taken off the race by the organizer:
  // whether it is refunded is a person's call, made in ATH Business.
  if (confirmedIt && data.status === "cancelled") return { state: "cancelled" };

  // Confirmed by another payment and cancelled since: this one pays for a
  // spot the runner no longer has.
  if (data.status === "cancelled") {
    const done = await refund(row, "registrationCancelled");
    return { state: "refunded", error: "registrationCancelledRefunded", refundPending: !done };
  }

  // Confirmed earlier by a card, a hand-sent payment or another push: this
  // one is a second payment. The sign-up itself is fine.
  if (!confirmedIt) {
    await refund(row, "duplicate");
    return { state: "confirmed", registration: data, duplicate: true };
  }

  await scheduleRegistrationEmail(data);
  return { state: "confirmed", registration: data };
}

/**
 * Give a completed payment back in full and tell the runner. Records why
 * first, so a refund that fails is retried by the sweep; claims the attempt,
 * so two callers cannot both send one. Resolves true once the money is back.
 */
async function refund(row: Payment, reason: RefundReason): Promise<boolean> {
  const admin = createAdminClient();
  if (!row.refund_reason) {
    await admin
      .from("ath_movil_button_payments")
      .update({ refund_reason: reason, settled_at: new Date().toISOString() })
      .eq("ecommerce_id", row.ecommerce_id)
      .is("refund_reason", null);
  }
  if (row.refunded_at) return true;

  const stale = new Date(Date.now() - 2 * CLAIM_MS).toISOString();
  const { data: claimed } = await admin
    .from("ath_movil_button_payments")
    .update({ refunding_at: new Date().toISOString() })
    .eq("ecommerce_id", row.ecommerce_id)
    .is("refunded_at", null)
    .or(`refunding_at.is.null,refunding_at.lt.${stale}`)
    .select("*")
    .maybeSingle();
  if (!claimed) {
    const now = await load(row.ecommerce_id);
    return Boolean(now?.refunded_at);
  }

  const amount = Number(claimed.paid_total ?? claimed.amount);
  const keys = await getAccountKeys(claimed.account_id);
  const failed = (error: string) => {
    logCritical("ATH_MOVIL_REFUND_FAILED", "An ATH Móvil refund failed; the runner is still charged.", {
      ecommerceId: claimed.ecommerce_id,
      registration: claimed.registration_id,
      amount,
      reason,
      error,
    });
    return admin
      .from("ath_movil_button_payments")
      .update({ refunding_at: null })
      .eq("ecommerce_id", claimed.ecommerce_id)
      .then(() => false);
  };
  if (!keys) return failed("The account has no keys on file.");
  if (!claimed.reference_number) return failed("ATH Móvil gave no reference number.");

  let refundReference: string | null;
  try {
    ({ referenceNumber: refundReference } = await refundPayment({
      publicToken: keys.publicToken,
      privateToken: keys.privateToken,
      referenceNumber: claimed.reference_number,
      amount,
      message: claimed.registration_id
        ? `Neons Running ${paymentCode(claimed.registration_id)}`
        : "Neons Running",
    }));
  } catch (err) {
    return failed(errorText(err));
  }

  const { error } = await admin
    .from("ath_movil_button_payments")
    .update({
      refunded_at: new Date().toISOString(),
      refund_reference: refundReference,
      refunding_at: null,
    })
    .eq("ecommerce_id", claimed.ecommerce_id);
  if (error) {
    // The money is back; only our record of it is missing. The claim keeps
    // the sweep off it for two minutes, and ATH Móvil refuses a second
    // refund past what was paid.
    console.error(`Recording the refund of ${claimed.ecommerce_id} failed:`, error.message);
  }

  await schedulePaymentRefundedEmail(
    {
      id: claimed.ecommerce_id,
      email: claimed.email,
      eventId: claimed.event_id,
      runnerId: claimed.runner_id,
      amount,
    },
    reason,
  );
  return true;
}

// ---------------------------------------------------------------------------
// Callers other than the payment step

/**
 * Settle or withdraw every payment still open for a sign-up, before another
 * is opened or the runner pays by hand. `busy`: one was approved and is
 * being authorized right now, or ATH Móvil could not be asked.
 */
export async function closeOpenButtonPayments(
  registrationId: string,
): Promise<{ state: "clear" } | { state: "busy" } | { state: "confirmed"; registration: Registration }> {
  const { data: rows } = await createAdminClient()
    .from("ath_movil_button_payments")
    .select("ecommerce_id, account_id, auth_token")
    .eq("registration_id", registrationId)
    .or("status.in.(open,confirm,authorizing),and(status.eq.completed,settled_at.is.null)");

  let busy = false;
  for (const row of rows ?? []) {
    let outcome = await syncButtonPayment(row.ecommerce_id);
    if (outcome.state === "waiting") {
      const keys = await getAccountKeys(row.account_id);
      if (keys) {
        await cancelPayment({
          publicToken: keys.publicToken,
          ecommerceId: row.ecommerce_id,
          authToken: row.auth_token,
        }).catch((err) =>
          console.error(`Withdrawing ATH Móvil payment ${row.ecommerce_id} failed:`, errorText(err)),
        );
      }
      // Withdrawn, or approved just before: read which.
      outcome = await syncButtonPayment(row.ecommerce_id);
    }
    if (outcome.state === "confirmed") {
      return { state: "confirmed", registration: outcome.registration };
    }
    if (outcome.state === "waiting" || outcome.state === "unknown") busy = true;
  }
  return busy ? { state: "busy" } : { state: "clear" };
}

/**
 * Bring the runner's payments for this race up to date: they approved in the
 * app and closed the tab, then came back. Quiet on every failure.
 */
export async function reconcileButtonPayments(runnerId: string, eventId: string): Promise<void> {
  const { data: rows } = await createAdminClient()
    .from("ath_movil_button_payments")
    .select("ecommerce_id")
    .eq("runner_id", runnerId)
    .eq("event_id", eventId)
    .or("status.in.(open,confirm,authorizing),and(status.eq.completed,settled_at.is.null)");
  for (const row of rows ?? []) {
    await syncButtonPayment(row.ecommerce_id).catch((err) =>
      console.error(`Reconciling ATH Móvil payment ${row.ecommerce_id} failed:`, err),
    );
  }
}

/**
 * The cron's pass: every payment still in flight, unsettled, or owed a
 * refund, oldest first. Returns how many were looked at.
 */
export async function sweepButtonPayments(limit = 25): Promise<number> {
  const { data: rows, error } = await createAdminClient()
    .from("ath_movil_button_payments")
    .select("ecommerce_id")
    .or(
      "status.in.(open,confirm,authorizing)," +
        "and(status.eq.completed,settled_at.is.null)," +
        "and(refund_reason.not.is.null,refunded_at.is.null)",
    )
    .order("created_at")
    .limit(limit);
  if (error) throw new Error(error.message);
  for (const row of rows ?? []) {
    await syncButtonPayment(row.ecommerce_id).catch((err) =>
      console.error(`Sweeping ATH Móvil payment ${row.ecommerce_id} failed:`, err),
    );
  }
  return rows?.length ?? 0;
}
