import { revalidatePath } from "next/cache";
import { sweepPayPalOrders } from "@/lib/paypal/payments";
import { isCronRequest } from "@/lib/cron";

/**
 * Moves along every PayPal order still in flight: a capture whose caller
 * died, money that was clearing at PayPal, an order captured but not yet
 * turned into a sign-up, a refund that failed. See `lib/paypal/payments.ts`.
 *
 * Called each minute by the database's pg_cron, only while there is such an
 * order (20261224120100_paypal_payments.sql), with
 * `Authorization: Bearer $CRON_SECRET`, like the other cron routes.
 */
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isCronRequest(request)) {
    return new Response("Unauthorized.", { status: 401 });
  }

  try {
    const swept = await sweepPayPalOrders();
    if (swept > 0) revalidatePath("/", "layout");
    return Response.json({ swept }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Sweeping PayPal orders failed:", err);
    return Response.json({ swept: 0, failed: true }, { status: 500 });
  }
}
