import "server-only";

/**
 * Evertec's ATH Móvil Payment Button API, the calls this app makes and
 * nothing more. Documented at github.com/evertec/ATHM-Payment-Button-API
 * (REST) and github.com/evertec/athmovil-webhooks.
 *
 * A payment goes: `createPayment` opens it and ATH Móvil pushes it to the
 * runner's phone; the runner approves it in the app, which moves it from
 * OPEN to CONFIRM; `authorize` then takes the money (COMPLETED). Left
 * unapproved past its timeout, or turned down, it ends as CANCEL.
 *
 * There is no test environment: every call here is against production, with
 * real money. Things the documentation leaves open, and that were settled by
 * guessing until they can be tried with a live account:
 *
 * - The bearer on `findPayment` and `cancel` is the `auth_token` that
 *   `createPayment` returned. The documentation shows a bearer header with
 *   no say on which token.
 * - Amounts are sent as numbers with two decimals; the examples use both
 *   strings and numbers.
 * - Answers come wrapped as `{ status, message, errorcode, data }`. The
 *   webhook subscription's answer is not documented, so any 2xx counts.
 *
 * Every call times out after 15 seconds and throws `AthMovilApiError`.
 */

const BASE = "https://payments.athmovil.com/api/business-transaction/ecommerce";
const WEBHOOK_SUBSCRIPTION = "https://www.athmovil.com/transactions/webhook/post";
const TIMEOUT_MS = 15_000;

/** What ATH Móvil says a payment is doing. */
export type EcommerceStatus = "OPEN" | "CONFIRM" | "COMPLETED" | "CANCEL";

/** A payment as `findPayment` and `authorize` describe it. */
export type EcommercePayment = {
  ecommerceId: string;
  ecommerceStatus: EcommerceStatus | string;
  /** ATH Móvil's transaction id; empty until completed. */
  referenceNumber: string;
  total: number;
  totalRefundedAmount?: number;
};

export class AthMovilApiError extends Error {
  constructor(
    message: string,
    /** ATH Móvil's error code, e.g. "BTRA_0032"; null when there was none. */
    readonly code: string | null,
    /** The HTTP status; 0 when no answer came back. */
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "AthMovilApiError";
  }
}

type Envelope<T> = {
  status?: string;
  message?: string;
  errorcode?: string;
  data?: T;
};

async function call<T>(
  path: string,
  init: { method?: "POST" | "PUT"; body?: unknown; bearer?: string },
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path.startsWith("https://") ? path : `${BASE}${path}`, {
      method: init.method ?? "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new AthMovilApiError(
      err instanceof Error ? err.message : "ATH Móvil did not answer.",
      null,
      0,
    );
  }

  let json: Envelope<T> | null = null;
  try {
    json = (await res.json()) as Envelope<T>;
  } catch {
    // Not JSON: judged by the status alone below.
  }

  if (!res.ok || json?.status !== "success") {
    throw new AthMovilApiError(
      json?.message || `ATH Móvil answered ${res.status}.`,
      // "error.code.en.BTRA_0032" and "BTRA_0032" both appear.
      json?.errorcode ? json.errorcode.replace(/^error\.code\.[a-z]+\./, "") : null,
      res.status,
    );
  }
  return json.data as T;
}

/** Two decimals, as a number: 25 → 25, 25.5 → 25.5, 25.999 → 26. */
function money(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export type NewPayment = {
  publicToken: string;
  total: number;
  /** The runner's ATH Móvil phone number, ten digits. */
  phoneNumber: string;
  /** Seconds the runner has to approve it: 120 to 600. */
  timeoutSeconds: number;
  /** Up to 40 characters each, shown in the business's reports. */
  metadata1: string;
  metadata2: string;
  /** One line on the runner's payment screen. */
  item: { name: string; description: string };
};

/** Open a payment. ATH Móvil pushes it to the runner's phone. */
export async function createPayment(
  p: NewPayment,
): Promise<{ ecommerceId: string; authToken: string }> {
  const total = money(p.total);
  const data = await call<{ ecommerceId?: string; auth_token?: string }>("/payment", {
    body: {
      env: "production",
      publicToken: p.publicToken,
      timeout: p.timeoutSeconds,
      total,
      subtotal: total,
      tax: 0,
      metadata1: p.metadata1.slice(0, 40),
      metadata2: p.metadata2.slice(0, 40),
      items: [
        {
          name: p.item.name.slice(0, 60),
          description: p.item.description.slice(0, 60),
          quantity: 1,
          price: total,
          tax: null,
          metadata: null,
        },
      ],
      phoneNumber: p.phoneNumber,
    },
  });
  if (!data?.ecommerceId || !data.auth_token) {
    throw new AthMovilApiError("ATH Móvil opened no payment.", null, 200);
  }
  return { ecommerceId: data.ecommerceId, authToken: data.auth_token };
}

/** Where a payment stands. */
export function findPayment(p: {
  publicToken: string;
  ecommerceId: string;
  authToken: string;
}): Promise<EcommercePayment> {
  return call<EcommercePayment>("/business/findPayment", {
    bearer: p.authToken,
    body: { ecommerceId: p.ecommerceId, publicToken: p.publicToken },
  });
}

/** Take the money for a payment the runner approved (CONFIRM). */
export function authorize(authToken: string): Promise<EcommercePayment> {
  return call<EcommercePayment>("/authorization", { bearer: authToken });
}

/** Withdraw a payment the runner has not approved. */
export async function cancelPayment(p: {
  publicToken: string;
  ecommerceId: string;
  authToken: string;
}): Promise<void> {
  await call<unknown>("/business/cancel", {
    bearer: p.authToken,
    body: { ecommerceId: p.ecommerceId, publicToken: p.publicToken },
  });
}

/** Give a completed payment's money back, in full or in part. */
export async function refundPayment(p: {
  publicToken: string;
  privateToken: string;
  referenceNumber: string;
  amount: number;
  /** Shown to the runner; ATH Móvil takes up to 50 characters. */
  message: string;
}): Promise<{ referenceNumber: string | null }> {
  const data = await call<{ refund?: { referenceNumber?: string; status?: string } }>(
    "/refund",
    {
      body: {
        publicToken: p.publicToken,
        privateToken: p.privateToken,
        referenceNumber: p.referenceNumber,
        amount: money(p.amount),
        message: p.message.slice(0, 50),
      },
    },
  );
  if (data?.refund?.status && data.refund.status !== "COMPLETED") {
    throw new AthMovilApiError(`Refund ended as ${data.refund.status}.`, null, 200);
  }
  return { referenceNumber: data?.refund?.referenceNumber ?? null };
}

/**
 * Point the account's webhooks at our listener, for the ecommerce events.
 * Also the only call that proves a key pair is right before money moves:
 * ATH Móvil refuses it for keys it does not know.
 */
export async function subscribeWebhooks(p: {
  publicToken: string;
  privateToken: string;
  listenerURL: string;
}): Promise<void> {
  let res: Response;
  try {
    res = await fetch(WEBHOOK_SUBSCRIPTION, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        publicToken: p.publicToken,
        privateToken: p.privateToken,
        listenerURL: p.listenerURL,
        paymentReceivedEvent: false,
        refundSentEvent: false,
        donationReceivedEvent: false,
        ecommercePaymentReceivedEvent: true,
        ecommercePaymentCancelledEvent: true,
        ecommercePaymentExpiredEvent: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new AthMovilApiError(
      err instanceof Error ? err.message : "ATH Móvil did not answer.",
      null,
      0,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new AthMovilApiError(text.slice(0, 200) || `ATH Móvil answered ${res.status}.`, null, res.status);
  }
}
