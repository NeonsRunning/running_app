import "server-only";
import { logCritical } from "@/lib/log";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * What PayPal's webhook reports about money already taken, written onto the
 * sign-up it paid for — the PayPal side of `recordRefund()` and
 * `recordDispute()` in `lib/events/payments.ts`.
 *
 * Only a sign-up this capture actually confirmed is touched: one confirmed
 * by PayPal, with the capture id as its `payment_reference`. The refunds this
 * app makes itself (duplicates, late payments) are of captures that confirmed
 * nothing, so they match no row and are left alone.
 *
 * Each resolves false on a database failure, so the webhook answers with an
 * error and PayPal delivers it again.
 */

/** The parts of a refund or reversal event this reads. */
export type RefundResource = {
  id?: string;
  status?: string;
  amount?: { value?: string };
  seller_payable_breakdown?: { total_refunded_amount?: { value?: string } };
  links?: { href?: string; rel?: string }[];
};

/** The capture a refund was made against: its `up` link names it. */
export function refundedCaptureId(resource: RefundResource): string | null {
  for (const link of resource.links ?? []) {
    if (link.rel !== "up" || !link.href) continue;
    const match = /\/v2\/payments\/captures\/([A-Za-z0-9-]+)$/.exec(link.href);
    if (match) return match[1];
  }
  return null;
}

/**
 * A refund made on a capture — from the PayPal dashboard, usually, after a
 * runner was taken off a race — or a reversal (PayPal took the money back).
 * The stored total only ever rises, so a delivery that arrives late cannot
 * lower it. Given back in full, the sign-up is cancelled as well.
 */
export async function recordPayPalRefund(
  captureId: string,
  refundedTotal: number,
  /** A reversal takes everything back, whatever the total says. */
  full = false,
): Promise<boolean> {
  if (!Number.isFinite(refundedTotal) || refundedTotal <= 0) return true;

  const admin = createAdminClient();
  const { data: rows, error } = await admin
    .from("registrations")
    .update({
      amount_refunded: refundedTotal,
      refunded_at: new Date().toISOString(),
    })
    .eq("payment_reference", captureId)
    .eq("payment_method", "paypal")
    .in("status", ["confirmed", "cancelled"])
    .lte("amount_refunded", refundedTotal)
    .select("amount");
  if (error) {
    console.error(`Recording the refund on PayPal capture ${captureId} failed:`, error.message);
    return false;
  }
  const paid = rows?.[0] ? Number(rows[0].amount) : null;
  if (full || (paid !== null && Math.round(refundedTotal * 100) >= Math.round(paid * 100))) {
    return cancelUnpaid(captureId);
  }
  return true;
}

/** The parts of a dispute event this reads. */
export type DisputeResource = {
  dispute_id?: string;
  create_time?: string;
  status?: string;
  dispute_amount?: { value?: string };
  dispute_outcome?: { outcome_code?: string };
  disputed_transactions?: { seller_transaction_id?: string }[];
};

/**
 * PayPal's dispute states, in the words Stripe uses — the ones
 * `dispute_status` holds and the admin figures count: `lost` took the money
 * back, `won` and `warning_closed` left it with us, anything else is open.
 */
export function disputeStatus(resource: DisputeResource): string {
  if (resource.status === "RESOLVED") {
    switch (resource.dispute_outcome?.outcome_code) {
      case "RESOLVED_BUYER_FAVOUR":
      case "ACCEPTED":
        return "lost";
      // Withdrawn by the runner, decided for us, or paid out by PayPal itself.
      default:
        return "won";
    }
  }
  if (resource.status === "WAITING_FOR_SELLER_RESPONSE") return "needs_response";
  return "under_review";
}

/**
 * A dispute (a claim or chargeback) on a capture, and its status as PayPal
 * moves it along. Logged loudly: someone has to answer it in PayPal's
 * Resolution Center before its deadline. A dispute we lost cancels the
 * sign-up, as a full refund does.
 */
export async function recordPayPalDispute(resource: DisputeResource): Promise<boolean> {
  const captureIds = (resource.disputed_transactions ?? [])
    .map((t) => t.seller_transaction_id)
    .filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id));
  if (captureIds.length === 0) return true;

  const status = disputeStatus(resource);
  logCritical(
    "PAYPAL_PAYMENT_DISPUTED",
    "A PayPal payment was disputed; answer it in PayPal's Resolution Center.",
    { dispute: resource.dispute_id ?? null, captures: captureIds, status },
  );

  const admin = createAdminClient();
  const { error } = await admin
    .from("registrations")
    .update({
      disputed_at: resource.create_time ?? new Date().toISOString(),
      dispute_status: status,
    })
    .in("payment_reference", captureIds)
    .eq("payment_method", "paypal")
    .in("status", ["confirmed", "cancelled"]);
  if (error) {
    console.error(`Recording PayPal dispute ${resource.dispute_id} failed:`, error.message);
    return false;
  }
  if (status !== "lost") return true;
  for (const captureId of captureIds) {
    if (!(await cancelUnpaid(captureId))) return false;
  }
  return true;
}

/**
 * Cancel the sign-up a capture confirmed, now that the money went back: see
 * `cancel_unpaid_paypal_registration()`. Cancelling twice is a no-op.
 */
async function cancelUnpaid(captureId: string): Promise<boolean> {
  const { error } = await createAdminClient().rpc("cancel_unpaid_paypal_registration", {
    p_capture_id: captureId,
  });
  if (error) {
    console.error(`Cancelling the sign-up paid by PayPal capture ${captureId} failed:`, error.message);
    return false;
  }
  return true;
}
