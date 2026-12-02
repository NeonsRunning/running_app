import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `payments.ts` against an in-memory stand-in for the tables it touches and
 * a mocked PayPal API. The stand-in evaluates the filters the module uses —
 * eq, neq, in, is, lt, gte and PostgREST `or(...)` strings — so the claims
 * that keep an order from being captured or refunded twice are tested for
 * real. (The same stand-in as `lib/ath-movil/button/payments.test.ts`.)
 */

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};

const api = {
  createOrder: vi.fn(),
  getOrder: vi.fn(),
  captureOrder: vi.fn(),
  refundCapture: vi.fn(),
};
const rpc = vi.fn();
const scheduleRefundEmail = vi.fn();
const scheduleConfirmationEmail = vi.fn();
const logCritical = vi.fn();
const CONFIG = {
  clientId: "pp-client",
  clientSecret: "pp-secret",
  environment: "sandbox",
  webhookId: "wh-1",
};
const getPayPalConfig = vi.fn((): unknown => CONFIG);

// --- A tiny PostgREST ------------------------------------------------------

type Pred = (r: Row) => boolean;

function literal(v: string): unknown {
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}

function compare(a: unknown, b: unknown): number {
  return String(a).localeCompare(String(b));
}

/** Split on commas not inside parentheses. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function parseOne(term: string): Pred {
  if (term.startsWith("and(")) {
    const parts = splitTop(term.slice(4, -1)).map(parseOne);
    return (r) => parts.every((p) => p(r));
  }
  const [col, ...rest] = term.split(".");
  const op = rest.join(".");
  if (op.startsWith("in.(")) {
    const vals = op.slice(4, -1).split(",");
    return (r) => vals.includes(String(r[col]));
  }
  if (op === "is.null") return (r) => r[col] === null || r[col] === undefined;
  if (op === "not.is.null") return (r) => r[col] !== null && r[col] !== undefined;
  const [kind, ...v] = op.split(".");
  const value = literal(v.join("."));
  if (kind === "eq") return (r) => r[col] === value;
  if (kind === "lt") return (r) => r[col] !== null && compare(r[col], value) < 0;
  throw new Error(`Unsupported filter: ${term}`);
}

function from(table: string) {
  const preds: Pred[] = [];
  let mode: "select" | "update" | "insert" = "select";
  let patch: Row = {};
  let returning = false;
  let limit = Infinity;

  const run = (single: boolean) => {
    const rows = (tables[table] ??= []);
    if (mode === "insert") {
      rows.push({ created_at: new Date().toISOString(), status: "created", ...patch });
      return { data: null, error: null };
    }
    const hit = rows.filter((r) => preds.every((p) => p(r))).slice(0, limit);
    if (mode === "update") {
      for (const r of hit) Object.assign(r, patch);
      if (!returning) return { data: null, error: null };
    }
    const copies = hit.map((r) => ({ ...r }));
    return { data: single ? (copies[0] ?? null) : copies, error: null };
  };

  const q = {
    select: () => ((returning = mode !== "select"), q),
    insert: (row: Row) => ((mode = "insert"), (patch = row), q),
    update: (row: Row) => ((mode = "update"), (patch = row), q),
    eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), q),
    neq: (c: string, v: unknown) => (preds.push((r) => r[c] !== v), q),
    in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), q),
    is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), q),
    gte: (c: string, v: unknown) => (preds.push((r) => compare(r[c], v) >= 0), q),
    or: (s: string) => {
      const parts = splitTop(s).map(parseOne);
      preds.push((r) => parts.some((p) => p(r)));
      return q;
    },
    order: () => q,
    limit: (n: number) => ((limit = n), q),
    maybeSingle: () => Promise.resolve(run(true)),
    then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
      Promise.resolve(run(false)).then(resolve, reject),
  };
  return q;
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/email/payment-refunded", () => ({
  schedulePaymentRefundedEmail: scheduleRefundEmail,
}));
vi.mock("@/lib/email/registration-confirmed", () => ({
  scheduleRegistrationEmail: scheduleConfirmationEmail,
}));
vi.mock("@/lib/log", () => ({ logCritical }));
vi.mock("./config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config")>()),
  getPayPalConfig,
}));
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  ...api,
}));

const { syncPayPalOrder, startPayPalOrder, closeOpenPayPalOrders, sweepPayPalOrders } =
  await import("./payments");
const { PayPalApiError } = await import("./api");

// --- Fixtures ----------------------------------------------------------------

const REG = "3f9a1c2d-77b0-4e1a-9c3d-0123456789ab";

function order(overrides: Row = {}): Row {
  return {
    order_id: "ORDER-1",
    registration_id: REG,
    event_id: "ev-1",
    runner_id: "runner-1",
    email: "ana@example.test",
    amount: 35,
    status: "created",
    capturing_at: null,
    capture_id: null,
    paid_total: null,
    completed_at: null,
    settled_at: null,
    refund_reason: null,
    refunding_at: null,
    refunded_at: null,
    refund_id: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

function registration(overrides: Row = {}): Row {
  return {
    id: REG,
    runner_id: "runner-1",
    event_id: "ev-1",
    email: "ana@example.test",
    status: "pending",
    amount: 35,
    payment_submitted_at: null,
    paypal_order_id: null,
    ...overrides,
  };
}

/** PayPal's answer for an order, with a capture in `captureStatus` if given. */
function paypalOrder(status: string, captureStatus?: string, value = "35.00") {
  return {
    id: "ORDER-1",
    status,
    purchase_units: [
      {
        payments: captureStatus
          ? { captures: [{ id: "CAP-1", status: captureStatus, amount: { currency_code: "USD", value } }] }
          : undefined,
      },
    ],
  };
}

const confirmedReg = (orderId = "ORDER-1") => ({
  id: REG,
  status: "confirmed",
  paypal_order_id: orderId,
});

function raised(key: string) {
  return { data: null, error: { code: "P0001", message: key } };
}

const row = () => tables.paypal_orders[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const k of Object.keys(tables)) delete tables[k];
  getPayPalConfig.mockReturnValue(CONFIG);
  tables.paypal_orders = [order()];
  tables.registrations = [registration()];
  tables.events = [{ id: "ev-1", name: "Carrera 5K", status: "published", accepts_card_payments: true }];
  api.refundCapture.mockResolvedValue({ id: "REF-1", status: "COMPLETED" });
});

// --- Tests -------------------------------------------------------------------

describe("syncPayPalOrder", () => {
  it("waits while the runner has not approved the order", async () => {
    api.getOrder.mockResolvedValue(paypalOrder("CREATED"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "waiting" });
    expect(api.captureOrder).not.toHaveBeenCalled();
    expect(row().status).toBe("created");
  });

  it("captures an approved order and confirms the sign-up", async () => {
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));
    api.captureOrder.mockResolvedValue(paypalOrder("COMPLETED", "COMPLETED"));
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    const outcome = await syncPayPalOrder("ORDER-1");

    expect(outcome).toEqual({ state: "confirmed", registration: confirmedReg() });
    expect(api.captureOrder).toHaveBeenCalledWith(CONFIG, "ORDER-1");
    expect(rpc).toHaveBeenCalledWith("confirm_paypal_payment", { p_order_id: "ORDER-1" });
    expect(row()).toMatchObject({ status: "completed", capture_id: "CAP-1", paid_total: 35 });
    expect(scheduleConfirmationEmail).toHaveBeenCalledTimes(1);
    expect(api.refundCapture).not.toHaveBeenCalled();
  });

  it("charges nothing for a sign-up already paid another way", async () => {
    tables.registrations = [registration({ status: "confirmed", payment_method: "stripe" })];
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));

    const outcome = await syncPayPalOrder("ORDER-1");

    expect(outcome).toMatchObject({ state: "confirmed" });
    expect(api.captureOrder).not.toHaveBeenCalled();
    expect(row().status).toBe("voided");
  });

  it("charges nothing for a sign-up repriced since the order was opened", async () => {
    tables.registrations = [registration({ amount: 40 })];
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({
      state: "ended",
      error: "paymentPayPalRepriced",
    });
    expect(api.captureOrder).not.toHaveBeenCalled();
    expect(row().status).toBe("voided");
  });

  it("charges nothing while an ATH Móvil payment waits for review", async () => {
    tables.registrations = [registration({ payment_submitted_at: new Date().toISOString() })];
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({
      state: "ended",
      error: "paymentUnderReview",
    });
    expect(api.captureOrder).not.toHaveBeenCalled();
  });

  it("leaves an order another caller is capturing alone", async () => {
    tables.paypal_orders = [order({ status: "capturing", capturing_at: new Date().toISOString() })];

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "processing" });
    expect(api.getOrder).not.toHaveBeenCalled();
  });

  it("takes over a capture whose caller died", async () => {
    tables.paypal_orders = [
      order({ status: "capturing", capturing_at: new Date(Date.now() - 5 * 60_000).toISOString() }),
    ];
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));
    api.captureOrder.mockResolvedValue(paypalOrder("COMPLETED", "COMPLETED"));
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    expect(await syncPayPalOrder("ORDER-1")).toMatchObject({ state: "confirmed" });
    expect(api.captureOrder).toHaveBeenCalledTimes(1);
  });

  it("records a declined funding source as failed, with nothing charged", async () => {
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));
    api.captureOrder.mockRejectedValue(
      new PayPalApiError("Declined", "INSTRUMENT_DECLINED", 422),
    );

    expect(await syncPayPalOrder("ORDER-1")).toEqual({
      state: "ended",
      error: "paymentPayPalDeclined",
    });
    expect(row().status).toBe("failed");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("finds a capture whose answer was lost and settles it", async () => {
    api.getOrder
      .mockResolvedValueOnce(paypalOrder("APPROVED"))
      .mockResolvedValueOnce(paypalOrder("COMPLETED", "COMPLETED"));
    api.captureOrder.mockRejectedValue(new PayPalApiError("timeout", null, 0));
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    expect(await syncPayPalOrder("ORDER-1")).toMatchObject({ state: "confirmed" });
    expect(row().status).toBe("completed");
  });

  it("lets go of the claim when PayPal cannot be reached", async () => {
    api.getOrder
      .mockResolvedValueOnce(paypalOrder("APPROVED"))
      .mockRejectedValueOnce(new PayPalApiError("timeout", null, 0));
    api.captureOrder.mockRejectedValue(new PayPalApiError("timeout", null, 0));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "unknown" });
    expect(row()).toMatchObject({ status: "created", capturing_at: null });
  });

  it("waits out a capture PayPal is still clearing, then confirms it", async () => {
    api.getOrder.mockResolvedValueOnce(paypalOrder("APPROVED"));
    api.captureOrder.mockResolvedValue(paypalOrder("COMPLETED", "PENDING"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "processing" });
    expect(row()).toMatchObject({ status: "pending", capture_id: "CAP-1" });

    api.getOrder.mockResolvedValueOnce(paypalOrder("COMPLETED", "COMPLETED"));
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    expect(await syncPayPalOrder("ORDER-1")).toMatchObject({ state: "confirmed" });
    expect(api.captureOrder).toHaveBeenCalledTimes(1);
  });

  it("refunds a payment the race could no longer take", async () => {
    api.getOrder.mockResolvedValue(paypalOrder("APPROVED"));
    api.captureOrder.mockResolvedValue(paypalOrder("COMPLETED", "COMPLETED"));
    rpc.mockResolvedValue(raised("soldOut"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({
      state: "refunded",
      error: "soldOut",
      refundPending: false,
    });
    expect(api.refundCapture).toHaveBeenCalledWith(CONFIG, "CAP-1", expect.any(String));
    expect(row()).toMatchObject({ refund_reason: "soldOut", refund_id: "REF-1" });
    expect(row().refunded_at).not.toBeNull();
    expect(scheduleRefundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ORDER-1", amount: 35 }),
      "soldOut",
    );
  });

  it("refunds a second payment for a sign-up another payment confirmed", async () => {
    tables.paypal_orders = [order({ status: "completed", capture_id: "CAP-1", paid_total: 35 })];
    rpc.mockResolvedValue({ data: { ...confirmedReg(), paypal_order_id: null }, error: null });

    const outcome = await syncPayPalOrder("ORDER-1");

    expect(outcome).toMatchObject({ state: "confirmed", duplicate: true });
    expect(api.refundCapture).toHaveBeenCalledTimes(1);
    expect(row().refund_reason).toBe("duplicate");
    expect(scheduleConfirmationEmail).not.toHaveBeenCalled();
  });

  it("does not refund a sign-up this order confirmed and an organizer cancelled", async () => {
    tables.paypal_orders = [order({ status: "completed", capture_id: "CAP-1", paid_total: 35 })];
    rpc.mockResolvedValue({ data: { ...confirmedReg(), status: "cancelled" }, error: null });

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "cancelled" });
    expect(api.refundCapture).not.toHaveBeenCalled();
  });

  it("logs a failed refund and leaves it for the sweep", async () => {
    tables.paypal_orders = [order({ status: "completed", capture_id: "CAP-1", paid_total: 35 })];
    rpc.mockResolvedValue(raised("registrationClosed"));
    api.refundCapture.mockRejectedValueOnce(new PayPalApiError("down", null, 503));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({
      state: "refunded",
      error: "registrationClosed",
      refundPending: true,
    });
    expect(logCritical).toHaveBeenCalledWith(
      "PAYPAL_REFUND_FAILED",
      expect.any(String),
      expect.objectContaining({ orderId: "ORDER-1", captureId: "CAP-1" }),
    );
    expect(row()).toMatchObject({ refunded_at: null, refunding_at: null });

    // The sweep's turn: the refund goes through, once.
    expect(await sweepPayPalOrders()).toBe(1);
    expect(api.refundCapture).toHaveBeenCalledTimes(2);
    expect(row().refunded_at).not.toBeNull();
    expect(scheduleRefundEmail).toHaveBeenCalledTimes(1);
  });

  it("records an order PayPal no longer knows as failed", async () => {
    api.getOrder.mockRejectedValue(new PayPalApiError("Not found", "RESOURCE_NOT_FOUND", 404));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "ended" });
    expect(row().status).toBe("failed");
  });

  it("gives up on an order never approved within its lifetime", async () => {
    tables.paypal_orders = [
      order({ created_at: new Date(Date.now() - 7 * 60 * 60_000).toISOString() }),
    ];
    api.getOrder.mockResolvedValue(paypalOrder("CREATED"));

    expect(await syncPayPalOrder("ORDER-1")).toEqual({ state: "ended" });
    expect(row().status).toBe("failed");
  });
});

describe("startPayPalOrder", () => {
  beforeEach(() => {
    tables.paypal_orders = [];
    api.createOrder.mockResolvedValue({ id: "ORDER-2", status: "CREATED" });
  });

  it("opens an order for what the sign-up costs and records it", async () => {
    const started = await startPayPalOrder({ registrationId: REG, runnerId: "runner-1", locale: "es" });

    expect(started).toEqual({ ok: true, orderId: "ORDER-2" });
    expect(api.createOrder).toHaveBeenCalledWith(
      CONFIG,
      expect.objectContaining({ registrationId: REG, amount: 35, locale: "es-US" }),
    );
    expect(tables.paypal_orders).toEqual([
      expect.objectContaining({ order_id: "ORDER-2", registration_id: REG, amount: 35 }),
    ]);
  });

  it("refuses another runner's sign-up", async () => {
    expect(
      await startPayPalOrder({ registrationId: REG, runnerId: "someone-else", locale: "en" }),
    ).toEqual({ ok: false, error: "registrationFailed" });
    expect(api.createOrder).not.toHaveBeenCalled();
  });

  it("refuses a race whose organizer switched online payments off", async () => {
    tables.events[0].accepts_card_payments = false;

    expect(
      await startPayPalOrder({ registrationId: REG, runnerId: "runner-1", locale: "en" }),
    ).toEqual({ ok: false, error: "paymentsUnavailable" });
  });

  it("refuses while an ATH Móvil payment waits for review", async () => {
    tables.registrations = [registration({ payment_submitted_at: new Date().toISOString() })];

    expect(
      await startPayPalOrder({ registrationId: REG, runnerId: "runner-1", locale: "en" }),
    ).toEqual({ ok: false, error: "paymentUnderReview" });
  });

  it("voids the order an earlier click opened", async () => {
    tables.paypal_orders = [order()];

    await startPayPalOrder({ registrationId: REG, runnerId: "runner-1", locale: "en" });

    expect(tables.paypal_orders.map((o) => [o.order_id, o.status])).toEqual([
      ["ORDER-1", "voided"],
      ["ORDER-2", "created"],
    ]);
  });

  it("is unavailable without PayPal's keys", async () => {
    getPayPalConfig.mockReturnValue(null);

    expect(
      await startPayPalOrder({ registrationId: REG, runnerId: "runner-1", locale: "en" }),
    ).toEqual({ ok: false, error: "paymentsUnavailable" });
  });
});

describe("closeOpenPayPalOrders", () => {
  it("voids orders not captured, so approving one later charges nothing", async () => {
    expect(await closeOpenPayPalOrders(REG)).toEqual({ state: "clear" });
    expect(row().status).toBe("voided");
  });

  it("is busy while an order is being captured", async () => {
    tables.paypal_orders = [order({ status: "capturing", capturing_at: new Date().toISOString() })];

    expect(await closeOpenPayPalOrders(REG)).toEqual({ state: "busy" });
    expect(row().status).toBe("capturing");
  });

  it("leaves money PayPal is still clearing to clear", async () => {
    tables.paypal_orders = [order({ status: "pending", capture_id: "CAP-1" })];

    expect(await closeOpenPayPalOrders(REG)).toEqual({ state: "clear" });
    expect(row().status).toBe("pending");
  });

  it("confirms the sign-up a completed order paid for", async () => {
    tables.paypal_orders = [order({ status: "completed", capture_id: "CAP-1", paid_total: 35 })];
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    expect(await closeOpenPayPalOrders(REG)).toMatchObject({ state: "confirmed" });
  });
});
