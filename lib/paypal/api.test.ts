import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `api.ts` against a stubbed `fetch`: the OAuth token, what is sent to
 * PayPal, and how its errors come back.
 */

vi.mock("server-only", () => ({}));

const {
  captureOrder,
  createOrder,
  refundCapture,
  resetPayPalToken,
  verifyWebhookSignature,
  PayPalApiError,
} = await import("./api");

const CONFIG = {
  clientId: "pp-client",
  clientSecret: "pp-secret",
  environment: "sandbox" as const,
  webhookId: "wh-1",
};

const fetchMock = vi.fn();

function answer(status: number, body: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

const TOKEN = { access_token: "tok-1", expires_in: 32400 };

beforeEach(() => {
  resetPayPalToken();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** The calls made after the token, as [url, init]. */
const apiCalls = () =>
  fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/v1/oauth2/token"));

describe("PayPal API", () => {
  it("asks for a token once and reuses it", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/v1/oauth2/token") ? answer(200, TOKEN) : answer(201, { id: "ORDER-1", status: "CREATED" }),
    );

    await createOrder(CONFIG, {
      registrationId: "reg-1",
      amount: 35.5,
      description: "Carrera 5K",
      locale: "es-US",
      requestId: "req-1",
    });
    await createOrder(CONFIG, {
      registrationId: "reg-1",
      amount: 35.5,
      description: "Carrera 5K",
      locale: "es-US",
      requestId: "req-2",
    });

    const tokenCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/v1/oauth2/token"));
    expect(tokenCalls).toHaveLength(1);
    const [url, init] = tokenCalls[0];
    expect(url).toBe("https://api-m.sandbox.paypal.com/v1/oauth2/token");
    expect(init.headers.Authorization).toBe(
      `Basic ${Buffer.from("pp-client:pp-secret").toString("base64")}`,
    );
  });

  it("opens an order to capture, in dollars, for the sign-up", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/v1/oauth2/token") ? answer(200, TOKEN) : answer(201, { id: "ORDER-1", status: "CREATED" }),
    );

    const order = await createOrder(CONFIG, {
      registrationId: "reg-1",
      amount: 35.5,
      description: "Carrera 5K",
      locale: "en-US",
      requestId: "req-1",
    });

    expect(order.id).toBe("ORDER-1");
    const [[url, init]] = apiCalls();
    expect(url).toBe("https://api-m.sandbox.paypal.com/v2/checkout/orders");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer tok-1",
      "PayPal-Request-Id": "req-1",
    });
    const body = JSON.parse(init.body);
    expect(body.intent).toBe("CAPTURE");
    expect(body.purchase_units[0]).toMatchObject({
      custom_id: "reg-1",
      amount: { currency_code: "USD", value: "35.50" },
    });
    expect(body.payment_source.paypal.experience_context).toMatchObject({
      shipping_preference: "NO_SHIPPING",
      locale: "en-US",
    });
  });

  it("captures and refunds under request ids of their own, so a retry is a replay", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/v1/oauth2/token") ? answer(200, TOKEN) : answer(201, { id: "x", status: "COMPLETED" }),
    );

    await captureOrder(CONFIG, "ORDER-1");
    await refundCapture(CONFIG, "CAP-1", "Neons Running");

    const [[captureUrl, capture], [refundUrl, refund]] = apiCalls();
    expect(captureUrl).toBe("https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER-1/capture");
    expect(capture.headers["PayPal-Request-Id"]).toBe("capture-ORDER-1");
    expect(refundUrl).toBe("https://api-m.sandbox.paypal.com/v2/payments/captures/CAP-1/refund");
    expect(refund.headers["PayPal-Request-Id"]).toBe("refund-CAP-1");
  });

  it("reports PayPal's issue code on an error", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/v1/oauth2/token")
        ? answer(200, TOKEN)
        : answer(422, {
            name: "UNPROCESSABLE_ENTITY",
            details: [{ issue: "INSTRUMENT_DECLINED", description: "The instrument was declined." }],
          }),
    );

    const err = await captureOrder(CONFIG, "ORDER-1").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PayPalApiError);
    expect(err).toMatchObject({ issue: "INSTRUMENT_DECLINED", httpStatus: 422 });
  });

  it("asks for a new token after PayPal refuses the cached one", async () => {
    let first = true;
    fetchMock.mockImplementation((url: string) => {
      if (url.endsWith("/v1/oauth2/token")) return answer(200, TOKEN);
      if (first) {
        first = false;
        return answer(401, { name: "AUTHENTICATION_FAILURE" });
      }
      return answer(201, { id: "ORDER-1", status: "COMPLETED" });
    });

    await expect(captureOrder(CONFIG, "ORDER-1")).rejects.toBeInstanceOf(PayPalApiError);
    await captureOrder(CONFIG, "ORDER-1");

    const tokenCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/v1/oauth2/token"));
    expect(tokenCalls).toHaveLength(2);
  });

  it("trusts a webhook only when PayPal verifies it", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith("/v1/oauth2/token")
        ? answer(200, TOKEN)
        : answer(200, { verification_status: "FAILURE" }),
    );
    const headers = {
      authAlgo: "SHA256withRSA",
      certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT",
      transmissionId: "t-1",
      transmissionSig: "sig",
      transmissionTime: "2026-12-01T00:00:00Z",
    };

    expect(await verifyWebhookSignature(CONFIG, headers, { id: "WH-1" })).toBe(false);
    const [[, init]] = apiCalls();
    expect(JSON.parse(init.body)).toMatchObject({ webhook_id: "wh-1", webhook_event: { id: "WH-1" } });

    // Without a webhook id there is nothing to verify against.
    fetchMock.mockClear();
    expect(await verifyWebhookSignature({ ...CONFIG, webhookId: null }, headers, {})).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
