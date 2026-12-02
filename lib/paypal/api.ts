import "server-only";
import { apiBase, toPayPalAmount, type PayPalConfig } from "./config";

/**
 * PayPal's REST API, the calls this app makes and nothing more: Orders v2
 * to take a payment, Payments v2 to refund one, and the webhook signature
 * check. Documented at developer.paypal.com/docs/api/orders/v2/ and
 * developer.paypal.com/docs/api/payments/v2/.
 *
 * Every call authenticates with an OAuth token from the app's client id and
 * secret, cached until shortly before it expires; times out after 15
 * seconds; and throws `PayPalApiError` on anything but a 2xx. The calls that
 * move money carry a `PayPal-Request-Id`, so repeating one — a retry, two
 * callers at once — replays the first answer instead of acting twice.
 */

const TIMEOUT_MS = 15_000;

export class PayPalApiError extends Error {
  constructor(
    message: string,
    /** PayPal's first `details[].issue`, e.g. "INSTRUMENT_DECLINED", or its error `name`; null when there was none. */
    readonly issue: string | null,
    /** The HTTP status; 0 when no answer came back. */
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "PayPalApiError";
  }
}

type ErrorBody = {
  name?: string;
  message?: string;
  error?: string;
  error_description?: string;
  details?: { issue?: string; description?: string }[];
};

// ---------------------------------------------------------------------------
// Authentication

let cached: { key: string; token: string; expiresAt: number } | null = null;

/** Forget the cached token; for tests, and after PayPal refuses one. */
export function resetPayPalToken(): void {
  cached = null;
}

async function accessToken(config: PayPalConfig): Promise<string> {
  const key = `${config.environment}:${config.clientId}`;
  if (cached && cached.key === key && cached.expiresAt > Date.now()) return cached.token;

  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  let res: Response;
  try {
    res = await fetch(`${apiBase(config.environment)}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new PayPalApiError(err instanceof Error ? err.message : "PayPal did not answer.", null, 0);
  }
  const json = (await res.json().catch(() => null)) as
    | ({ access_token?: string; expires_in?: number } & ErrorBody)
    | null;
  if (!res.ok || !json?.access_token) {
    throw new PayPalApiError(
      json?.error_description || `PayPal refused the app's keys (${res.status}).`,
      json?.error ?? null,
      res.status,
    );
  }
  // A minute's margin, so a token never runs out mid-call.
  const lifetime = Math.max((json.expires_in ?? 0) - 60, 0) * 1000;
  cached = { key, token: json.access_token, expiresAt: Date.now() + lifetime };
  return json.access_token;
}

async function call<T>(
  config: PayPalConfig,
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; requestId?: string } = {},
): Promise<T> {
  const token = await accessToken(config);
  let res: Response;
  try {
    res = await fetch(`${apiBase(config.environment)}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
        ...(init.requestId ? { "PayPal-Request-Id": init.requestId } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new PayPalApiError(err instanceof Error ? err.message : "PayPal did not answer.", null, 0);
  }

  const json = (await res.json().catch(() => null)) as (T & ErrorBody) | null;
  if (!res.ok) {
    if (res.status === 401) resetPayPalToken();
    throw new PayPalApiError(
      json?.details?.[0]?.description || json?.message || `PayPal answered ${res.status}.`,
      json?.details?.[0]?.issue ?? json?.name ?? null,
      res.status,
    );
  }
  return json as T;
}

// ---------------------------------------------------------------------------
// Orders

/** What PayPal says an order is doing. */
export type OrderStatus =
  | "CREATED"
  | "SAVED"
  | "APPROVED"
  | "VOIDED"
  | "COMPLETED"
  | "PAYER_ACTION_REQUIRED";

/** What PayPal says a capture is doing. */
export type CaptureStatus =
  | "COMPLETED"
  | "DECLINED"
  | "PARTIALLY_REFUNDED"
  | "PENDING"
  | "REFUNDED"
  | "FAILED";

export type Capture = {
  id: string;
  status: CaptureStatus | string;
  amount?: { currency_code: string; value: string };
};

export type Order = {
  id: string;
  status: OrderStatus | string;
  purchase_units?: {
    custom_id?: string;
    amount?: { currency_code: string; value: string };
    payments?: { captures?: Capture[] };
  }[];
};

/** The order's capture, once it has one. */
export function captureOf(order: Order): Capture | null {
  return order.purchase_units?.[0]?.payments?.captures?.[0] ?? null;
}

export type NewOrder = {
  /** Ours: the sign-up it pays for. Comes back on the capture and in webhooks. */
  registrationId: string;
  amount: number;
  /** Shown to the runner in PayPal's window; PayPal takes up to 127 characters. */
  description: string;
  locale: "en-US" | "es-US";
  /** Makes opening the same order twice one call. */
  requestId: string;
};

export function createOrder(config: PayPalConfig, order: NewOrder): Promise<Order> {
  return call<Order>(config, "/v2/checkout/orders", {
    method: "POST",
    requestId: order.requestId,
    body: {
      intent: "CAPTURE",
      purchase_units: [
        {
          reference_id: order.registrationId,
          custom_id: order.registrationId,
          description: order.description.slice(0, 127),
          amount: { currency_code: "USD", value: toPayPalAmount(order.amount) },
        },
      ],
      payment_source: {
        paypal: {
          experience_context: {
            brand_name: "Neons Running",
            locale: order.locale,
            // A race sign-up ships nothing PayPal needs to know about.
            shipping_preference: "NO_SHIPPING",
            user_action: "PAY_NOW",
          },
        },
      },
    },
  });
}

export function getOrder(config: PayPalConfig, orderId: string): Promise<Order> {
  return call<Order>(config, `/v2/checkout/orders/${encodeURIComponent(orderId)}`);
}

/**
 * Take the money the runner approved. The request id is the order's own, so
 * however many callers capture it, PayPal captures it once and replays the
 * answer to the rest.
 */
export function captureOrder(config: PayPalConfig, orderId: string): Promise<Order> {
  return call<Order>(config, `/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: "POST",
    requestId: `capture-${orderId}`,
    body: {},
  });
}

// ---------------------------------------------------------------------------
// Captures and refunds

export type CaptureDetails = Capture & {
  supplementary_data?: { related_ids?: { order_id?: string } };
};

export function getCapture(config: PayPalConfig, captureId: string): Promise<CaptureDetails> {
  return call<CaptureDetails>(config, `/v2/payments/captures/${encodeURIComponent(captureId)}`);
}

export type Refund = {
  id: string;
  status: "CANCELLED" | "FAILED" | "PENDING" | "COMPLETED" | string;
};

/** Give a capture back in full. Once per capture, however often it is called. */
export function refundCapture(
  config: PayPalConfig,
  captureId: string,
  note: string,
): Promise<Refund> {
  return call<Refund>(config, `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
    method: "POST",
    requestId: `refund-${captureId}`,
    body: { note_to_payer: note.slice(0, 255) },
  });
}

// ---------------------------------------------------------------------------
// Webhooks

/** The headers PayPal signs a webhook delivery with. */
export type WebhookHeaders = {
  authAlgo: string;
  certUrl: string;
  transmissionId: string;
  transmissionSig: string;
  transmissionTime: string;
};

/**
 * Whether PayPal sent this delivery: PayPal checks the signature itself
 * against the webhook's id. False for anything it does not vouch for.
 */
export async function verifyWebhookSignature(
  config: PayPalConfig,
  headers: WebhookHeaders,
  event: unknown,
): Promise<boolean> {
  if (!config.webhookId) return false;
  const result = await call<{ verification_status?: string }>(
    config,
    "/v1/notifications/verify-webhook-signature",
    {
      method: "POST",
      body: {
        auth_algo: headers.authAlgo,
        cert_url: headers.certUrl,
        transmission_id: headers.transmissionId,
        transmission_sig: headers.transmissionSig,
        transmission_time: headers.transmissionTime,
        webhook_id: config.webhookId,
        webhook_event: event,
      },
    },
  );
  return result.verification_status === "SUCCESS";
}
