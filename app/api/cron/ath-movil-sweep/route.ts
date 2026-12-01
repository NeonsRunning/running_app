import { revalidatePath } from "next/cache";
import { sweepButtonPayments } from "@/lib/ath-movil/button/payments";
import { isCronRequest } from "@/lib/cron";

/**
 * Moves along every ATH Móvil Payment Button payment still in flight: the
 * runner approved it in their app and closed the tab before the payment step
 * heard (ATH Móvil only completes a payment once we authorize it, so nobody
 * else would), one ATH Móvil never reported back on, a refund that failed.
 * See `lib/ath-movil/button/payments.ts`.
 *
 * Called each minute by the database's pg_cron, only while there is such a
 * payment (20261223120000_ath_movil_payment_button.sql), with
 * `Authorization: Bearer $CRON_SECRET`, like the other cron routes.
 */
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    return new Response("Unauthorized.", { status: 401 });
  }

  try {
    const swept = await sweepButtonPayments();
    if (swept > 0) revalidatePath("/", "layout");
    return Response.json({ swept }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Sweeping ATH Móvil payments failed:", err);
    return Response.json({ swept: 0, failed: true }, { status: 500 });
  }
}
