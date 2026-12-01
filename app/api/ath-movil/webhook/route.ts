import { revalidatePath } from "next/cache";
import { syncButtonPayment } from "@/lib/ath-movil/button/payments";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * ATH Móvil's word that a Payment Button payment completed, was cancelled, or
 * expired. Saving an account's keys at /admin/payments/accounts subscribes
 * this route for those events (see `subscribeWebhooks`).
 *
 * ATH Móvil does not sign its webhooks, so nothing in the body is believed:
 * it only names a payment, and `syncButtonPayment` asks ATH Móvil itself,
 * with the account's keys, where that payment stands. A payment we did not
 * open is ignored, which leaves no way to make this route call ATH Móvil for
 * anything but our own payments.
 */
const ECOMMERCE_ID = /^[A-Za-z0-9-]{1,100}$/;

export async function POST(request: Request) {
  // Their payloads are a few hundred bytes.
  const text = await request.text();
  if (text.length > 20_000) return new Response("Too large.", { status: 413 });

  let ecommerceId: unknown;
  try {
    ecommerceId = (JSON.parse(text) as { ecommerceId?: unknown })?.ecommerceId;
  } catch {
    return new Response("Invalid JSON.", { status: 400 });
  }
  // Payments sent from the app by hand carry no ecommerceId: not ours to follow.
  if (typeof ecommerceId !== "string" || !ECOMMERCE_ID.test(ecommerceId)) {
    return Response.json({ received: true });
  }

  const { data: known, error } = await createAdminClient()
    .from("ath_movil_button_payments")
    .select("ecommerce_id")
    .eq("ecommerce_id", ecommerceId)
    .maybeSingle();
  if (error) return new Response("Could not read the payment.", { status: 500 });
  if (!known) return Response.json({ received: true });

  const outcome = await syncButtonPayment(ecommerceId);
  // The sweep retries what could not be settled now; ATH Móvil need not.
  if (outcome.state === "confirmed") revalidatePath("/", "layout");
  return Response.json({ received: true });
}
