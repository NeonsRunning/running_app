import { revalidatePath } from "next/cache";
import { verifyWebhookSignature } from "@/lib/paypal/api";
import { fromPayPalAmount, getPayPalConfig } from "@/lib/paypal/config";
import { syncPayPalOrder } from "@/lib/paypal/payments";
import {
  recordPayPalDispute,
  recordPayPalRefund,
  refundedCaptureId,
  type DisputeResource,
  type RefundResource,
} from "@/lib/paypal/records";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * PayPal's webhook, registered in the REST app's settings for this URL with
 * the events below; its id is PAYPAL_WEBHOOK_ID.
 *
 * Every delivery is checked with PayPal (`verify-webhook-signature`) before
 * anything in it is believed. Even then, an order event only names the
 * order: `syncPayPalOrder` asks PayPal itself where it stands, and orders we
 * did not open are ignored.
 *
 *   CHECKOUT.ORDER.APPROVED     the runner approved: capture it, even if
 *                               they closed the tab before the page could
 *   PAYMENT.CAPTURE.COMPLETED   money that was clearing has cleared
 *   PAYMENT.CAPTURE.PENDING     …or is still clearing
 *   PAYMENT.CAPTURE.DENIED      …or never will
 *   PAYMENT.CAPTURE.REFUNDED    refunded, by us or in PayPal
 *   PAYMENT.CAPTURE.REVERSED    taken back by PayPal
 *   CUSTOMER.DISPUTE.CREATED / UPDATED / RESOLVED
 *
 * A 5xx asks PayPal to deliver again, which it does for a few days; the
 * sweep retries what the database could not settle now in any case.
 */

const ID = /^[A-Za-z0-9-]{1,64}$/;

type WebhookEvent = {
  id?: string;
  event_type?: string;
  resource?: Record<string, unknown>;
};

export async function POST(request: Request) {
  const config = getPayPalConfig();
  if (!config?.webhookId) {
    return new Response("PayPal webhooks are not configured.", { status: 503 });
  }

  const text = await request.text();
  if (text.length > 200_000) return new Response("Too large.", { status: 413 });

  let event: WebhookEvent;
  try {
    event = JSON.parse(text) as WebhookEvent;
  } catch {
    return new Response("Invalid JSON.", { status: 400 });
  }

  const header = (name: string) => request.headers.get(name) ?? "";
  let verified: boolean;
  try {
    verified = await verifyWebhookSignature(
      config,
      {
        authAlgo: header("paypal-auth-algo"),
        certUrl: header("paypal-cert-url"),
        transmissionId: header("paypal-transmission-id"),
        transmissionSig: header("paypal-transmission-sig"),
        transmissionTime: header("paypal-transmission-time"),
      },
      event,
    );
  } catch (err) {
    console.error("Verifying a PayPal webhook failed:", err);
    // PayPal could not be asked: have it deliver again.
    return new Response("Could not verify.", { status: 503 });
  }
  if (!verified) return new Response("Invalid signature.", { status: 400 });

  const resource = event.resource ?? {};
  const type = event.event_type ?? "";

  if (type === "CHECKOUT.ORDER.APPROVED") {
    return followOrder(typeof resource.id === "string" ? resource.id : null);
  }

  if (
    type === "PAYMENT.CAPTURE.COMPLETED" ||
    type === "PAYMENT.CAPTURE.PENDING" ||
    type === "PAYMENT.CAPTURE.DENIED"
  ) {
    const related = resource.supplementary_data as
      | { related_ids?: { order_id?: unknown } }
      | undefined;
    const orderId = related?.related_ids?.order_id;
    return followOrder(typeof orderId === "string" ? orderId : null);
  }

  if (type === "PAYMENT.CAPTURE.REFUNDED") {
    const refund = resource as RefundResource;
    const captureId = refundedCaptureId(refund);
    if (!captureId) return Response.json({ received: true });
    const total = fromPayPalAmount(
      refund.seller_payable_breakdown?.total_refunded_amount?.value ?? refund.amount?.value,
    );
    const ok = await recordPayPalRefund(captureId, total);
    if (!ok) return new Response("Could not record the refund.", { status: 500 });
    revalidatePath("/", "layout");
    return Response.json({ received: true });
  }

  if (type === "PAYMENT.CAPTURE.REVERSED") {
    // The resource is the capture itself, or a refund pointing up to it.
    const reversal = resource as RefundResource;
    const captureId = refundedCaptureId(reversal) ?? (typeof reversal.id === "string" ? reversal.id : null);
    if (!captureId || !ID.test(captureId)) return Response.json({ received: true });
    const ok = await recordPayPalRefund(captureId, fromPayPalAmount(reversal.amount?.value), true);
    if (!ok) return new Response("Could not record the reversal.", { status: 500 });
    revalidatePath("/", "layout");
    return Response.json({ received: true });
  }

  if (type.startsWith("CUSTOMER.DISPUTE.")) {
    const ok = await recordPayPalDispute(resource as DisputeResource);
    if (!ok) return new Response("Could not record the dispute.", { status: 500 });
    revalidatePath("/", "layout");
    return Response.json({ received: true });
  }

  return Response.json({ received: true });
}

/** Move along an order we opened; any other is not ours to follow. */
async function followOrder(orderId: string | null): Promise<Response> {
  if (!orderId || !ID.test(orderId)) return Response.json({ received: true });

  const { data: known, error } = await createAdminClient()
    .from("paypal_orders")
    .select("order_id")
    .eq("order_id", orderId)
    .maybeSingle();
  if (error) return new Response("Could not read the order.", { status: 500 });
  if (!known) return Response.json({ received: true });

  const outcome = await syncPayPalOrder(orderId);
  if (outcome.state === "confirmed") revalidatePath("/", "layout");
  // What could not be settled now, the sweep retries.
  return Response.json({ received: true });
}
