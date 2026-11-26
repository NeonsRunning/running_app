import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `payments.ts` against an in-memory stand-in for the tables it touches and
 * a mocked ATH Móvil API. The stand-in evaluates the filters the module
 * uses — eq, neq, in, is, lt and PostgREST `or(...)` strings — so the claims
 * that keep a payment from being authorized or refunded twice are tested for
 * real.
 */

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};

const api = {
  createPayment: vi.fn(),
  findPayment: vi.fn(),
  authorize: vi.fn(),
  cancelPayment: vi.fn(),
  refundPayment: vi.fn(),
};
const rpc = vi.fn();
const scheduleRefundEmail = vi.fn();
const scheduleConfirmationEmail = vi.fn();
const logCritical = vi.fn();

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
  let mode: "select" | "update" | "insert" | "delete" = "select";
  let patch: Row = {};
  let returning = false;
  let limit = Infinity;

  const run = (single: boolean) => {
    const rows = (tables[table] ??= []);
    if (mode === "insert") {
      rows.push({ ...patch });
      return { data: null, error: null };
    }
    const hit = rows.filter((r) => preds.every((p) => p(r))).slice(0, limit);
    if (mode === "update") {
      for (const r of hit) Object.assign(r, patch);
      if (!returning) return { data: null, error: null };
    }
    if (mode === "delete") {
      tables[table] = rows.filter((r) => !hit.includes(r));
      return { data: null, error: null };
    }
    const copies = hit.map((r) => ({ ...r }));
    return { data: single ? (copies[0] ?? null) : copies, error: null };
  };

  const q = {
    select: () => ((returning = mode !== "select"), q),
    insert: (row: Row) => ((mode = "insert"), (patch = row), q),
    update: (row: Row) => ((mode = "update"), (patch = row), q),
    delete: () => ((mode = "delete"), q),
    eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), q),
    neq: (c: string, v: unknown) => (preds.push((r) => r[c] !== v), q),
    in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), q),
    is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), q),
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
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  ...api,
}));

const { syncButtonPayment, startButtonPayment, closeOpenButtonPayments } = await import(
  "./payments"
);
const { AthMovilApiError } = await import("./api");

// --- Fixtures ----------------------------------------------------------------

const REG = "3f9a1c2d-77b0-4e1a-9c3d-0123456789ab";
const ACCOUNT = "acc-1";

function payment(overrides: Row = {}): Row {
  return {
    ecommerce_id: "ec-1",
    registration_id: REG,
    event_id: "ev-1",
    runner_id: "runner-1",
    email: "ana@example.test",
    account_id: ACCOUNT,
    amount: 35,
    auth_token: "jwt-1",
    status: "open",
    expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    authorizing_at: null,
    reference_number: null,
    paid_total: null,
    completed_at: null,
    settled_at: null,
    refund_reason: null,
    refunding_at: null,
    refunded_at: null,
    refund_reference: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

function found(status: string, extra: Row = {}) {
  return {
    ecommerceId: "ec-1",
    ecommerceStatus: status,
    referenceNumber: status === "COMPLETED" ? "215070443-402894c185ab" : "",
    total: 35,
    ...extra,
  };
}

const confirmedReg = (ecommerceId = "ec-1") => ({
  id: REG,
  status: "confirmed",
  ath_movil_ecommerce_id: ecommerceId,
});

function raised(key: string) {
  return { data: null, error: { code: "P0001", message: key } };
}

const row = () => tables.ath_movil_button_payments[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const k of Object.keys(tables)) delete tables[k];
  tables.ath_movil_account_keys = [
    { account_id: ACCOUNT, public_token: "pub", private_token: "priv" },
  ];
  tables.ath_movil_button_payments = [payment()];
  api.refundPayment.mockResolvedValue({ referenceNumber: "rf-1" });
  api.cancelPayment.mockResolvedValue(undefined);
});

// --- Tests -------------------------------------------------------------------

describe("syncButtonPayment", () => {
  it("keeps waiting while the payment is on the runner's phone", async () => {
    api.findPayment.mockResolvedValue(found("OPEN"));
    const outcome = await syncButtonPayment("ec-1");
    expect(outcome.state).toBe("waiting");
    expect(api.findPayment).toHaveBeenCalledWith({
      publicToken: "pub",
      ecommerceId: "ec-1",
      authToken: "jwt-1",
    });
    expect(api.authorize).not.toHaveBeenCalled();
  });

  it("authorizes an approved payment, then confirms the sign-up", async () => {
    api.findPayment.mockResolvedValue(found("CONFIRM"));
    api.authorize.mockResolvedValue(found("COMPLETED"));
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    const outcome = await syncButtonPayment("ec-1");

    expect(outcome).toEqual({ state: "confirmed", registration: confirmedReg() });
    expect(api.authorize).toHaveBeenCalledWith("jwt-1");
    expect(rpc).toHaveBeenCalledWith("confirm_ath_movil_button_payment", {
      p_ecommerce_id: "ec-1",
    });
    expect(row()).toMatchObject({
      status: "completed",
      reference_number: "215070443-402894c185ab",
      paid_total: 35,
    });
    expect(scheduleConfirmationEmail).toHaveBeenCalledTimes(1);
  });

  it("authorizes once when two callers see it approved together", async () => {
    api.findPayment.mockResolvedValue(found("CONFIRM"));
    let release!: () => void;
    api.authorize.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(found("COMPLETED"));
        }),
    );
    rpc.mockResolvedValue({ data: confirmedReg(), error: null });

    const first = syncButtonPayment("ec-1");
    await vi.waitFor(() => expect(api.authorize).toHaveBeenCalled());
    const second = await syncButtonPayment("ec-1");
    release();
    await first;

    expect(api.authorize).toHaveBeenCalledTimes(1);
    expect(second.state).toBe("waiting");
  });

  it("puts a payment back to approved when authorizing fails, for a retry", async () => {
    api.findPayment.mockResolvedValue(found("CONFIRM"));
    api.authorize.mockRejectedValue(new AthMovilApiError("Communication Error", "BTRA_9998", 500));

    const outcome = await syncButtonPayment("ec-1");

    expect(outcome.state).toBe("waiting");
    expect(row()).toMatchObject({ status: "confirm", authorizing_at: null });
  });

  it("records a cancelled payment, and an expired one as expired", async () => {
    api.findPayment.mockResolvedValue(found("CANCEL"));
    expect(await syncButtonPayment("ec-1")).toEqual({ state: "ended", reason: "cancelled" });

    tables.ath_movil_button_payments = [
      payment({ expires_at: new Date(Date.now() - 1000).toISOString() }),
    ];
    expect(await syncButtonPayment("ec-1")).toEqual({ state: "ended", reason: "expired" });
  });

  it("withdraws a payment left open past its expiry", async () => {
    tables.ath_movil_button_payments = [
      payment({ expires_at: new Date(Date.now() - 5 * 60_000).toISOString() }),
    ];
    api.findPayment.mockResolvedValue(found("OPEN"));

    expect(await syncButtonPayment("ec-1")).toEqual({ state: "ended", reason: "expired" });
    expect(api.cancelPayment).toHaveBeenCalled();
    expect(row().status).toBe("expired");
  });

  it("refunds a payment that lost its spot, once, and tells the runner", async () => {
    api.findPayment.mockResolvedValue(found("COMPLETED", { total: 35 }));
    rpc.mockResolvedValue(raised("soldOut"));

    const outcome = await syncButtonPayment("ec-1");

    expect(outcome).toEqual({ state: "refunded", error: "soldOut", refundPending: false });
    expect(api.refundPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        publicToken: "pub",
        privateToken: "priv",
        referenceNumber: "215070443-402894c185ab",
        amount: 35,
      }),
    );
    expect(scheduleRefundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ec-1", email: "ana@example.test", amount: 35 }),
      "soldOut",
    );
    expect(row()).toMatchObject({ refund_reason: "soldOut", refund_reference: "rf-1" });
    expect(row().refunded_at).not.toBeNull();

    // Asked again — the webhook, the sweep — nothing more happens.
    await syncButtonPayment("ec-1");
    expect(api.refundPayment).toHaveBeenCalledTimes(1);
    expect(scheduleRefundEmail).toHaveBeenCalledTimes(1);
  });

  it("logs a failed refund as critical and retries it next time", async () => {
    api.findPayment.mockResolvedValue(found("COMPLETED"));
    rpc.mockResolvedValue(raised("registrationClosed"));
    api.refundPayment.mockRejectedValueOnce(new AthMovilApiError("Internal Error", "BTRA_9999", 500));

    const outcome = await syncButtonPayment("ec-1");

    expect(outcome).toEqual({
      state: "refunded",
      error: "registrationClosed",
      refundPending: true,
    });
    expect(logCritical).toHaveBeenCalledWith(
      "ATH_MOVIL_REFUND_FAILED",
      expect.any(String),
      expect.objectContaining({ ecommerceId: "ec-1" }),
    );
    expect(row()).toMatchObject({ refunded_at: null, refunding_at: null });

    const retried = await syncButtonPayment("ec-1");
    expect(retried).toEqual({ state: "refunded", error: "registrationClosed", refundPending: false });
    expect(api.refundPayment).toHaveBeenCalledTimes(2);
  });

  it("refunds a second payment for a sign-up already confirmed, and still shows it confirmed", async () => {
    api.findPayment.mockResolvedValue(found("COMPLETED"));
    rpc.mockResolvedValue({ data: confirmedReg("ec-other"), error: null });
    tables.registrations = [{ ...confirmedReg("ec-other") }];

    const outcome = await syncButtonPayment("ec-1");

    expect(outcome).toMatchObject({ state: "confirmed", duplicate: true });
    expect(scheduleRefundEmail).toHaveBeenCalledWith(expect.anything(), "duplicate");
    expect(scheduleConfirmationEmail).not.toHaveBeenCalled();

    // And again from the stored row, without a second refund.
    const again = await syncButtonPayment("ec-1");
    expect(again).toMatchObject({ state: "confirmed", duplicate: true });
    expect(api.refundPayment).toHaveBeenCalledTimes(1);
  });

  it("leaves a sign-up the organizer cancelled alone when this payment confirmed it", async () => {
    api.findPayment.mockResolvedValue(found("COMPLETED"));
    rpc.mockResolvedValue({ data: { ...confirmedReg(), status: "cancelled" }, error: null });

    expect(await syncButtonPayment("ec-1")).toEqual({ state: "cancelled" });
    expect(api.refundPayment).not.toHaveBeenCalled();
  });

  it("reports nothing it cannot read, and does not give up early", async () => {
    api.findPayment.mockRejectedValue(new AthMovilApiError("Communication Error", null, 0));
    expect(await syncButtonPayment("ec-1")).toEqual({ state: "unknown" });
    expect(row().status).toBe("open");
  });
});

describe("startButtonPayment", () => {
  beforeEach(() => {
    tables.ath_movil_button_payments = [];
    tables.registrations = [
      {
        id: REG,
        runner_id: "runner-1",
        event_id: "ev-1",
        status: "pending",
        amount: 35,
        email: "ana@example.test",
        payment_submitted_at: null,
      },
    ];
    tables.events = [{ id: "ev-1", name: "Carrera del Sol", ath_movil_account_id: ACCOUNT }];
    tables.ath_movil_accounts = [{ id: ACCOUNT, active: true, button_enabled: true }];
    api.createPayment.mockResolvedValue({ ecommerceId: "ec-9", authToken: "jwt-9" });
  });

  const start = (phone = "(787) 555-0148") =>
    startButtonPayment({ registrationId: REG, runnerId: "runner-1", phone });

  it("pushes the payment to the runner's phone and records it", async () => {
    const result = await start();

    expect(result).toMatchObject({ ok: true, ecommerceId: "ec-9" });
    expect(api.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        publicToken: "pub",
        total: 35,
        phoneNumber: "7875550148",
        metadata1: "NR-3F9A1C2D",
        metadata2: REG,
      }),
    );
    expect(tables.ath_movil_button_payments[0]).toMatchObject({
      ecommerce_id: "ec-9",
      registration_id: REG,
      auth_token: "jwt-9",
      amount: 35,
    });
  });

  it("refuses a phone that is not ten digits", async () => {
    expect(await start("555-0148")).toEqual({ ok: false, error: "athMovilPhoneInvalid" });
    expect(api.createPayment).not.toHaveBeenCalled();
  });

  it("falls back to paying by hand without keys", async () => {
    tables.ath_movil_account_keys = [];
    expect(await start()).toEqual({ ok: false, fallback: true });
  });

  it("falls back to paying by hand outside $1 to $1,500", async () => {
    tables.registrations[0].amount = 1600;
    expect(await start()).toEqual({ ok: false, fallback: true });
  });

  it("falls back, saying so, when ATH Móvil will not open it", async () => {
    api.createPayment.mockRejectedValue(new AthMovilApiError("Business is not active", "BTRA_0009", 400));
    expect(await start()).toEqual({ ok: false, fallback: true, error: "athMovilButtonFailed" });
  });

  it("withdraws an earlier open payment before pushing a new one", async () => {
    tables.ath_movil_button_payments = [payment({ ecommerce_id: "ec-old" })];
    api.findPayment
      .mockResolvedValueOnce(found("OPEN"))
      .mockResolvedValueOnce(found("CANCEL"));

    const result = await start();

    expect(api.cancelPayment).toHaveBeenCalledWith(
      expect.objectContaining({ ecommerceId: "ec-old" }),
    );
    expect(result).toMatchObject({ ok: true, ecommerceId: "ec-9" });
  });

  it("confirms instead when the earlier payment was approved meanwhile", async () => {
    tables.ath_movil_button_payments = [payment({ ecommerce_id: "ec-old" })];
    api.findPayment.mockResolvedValue(found("CONFIRM", { ecommerceId: "ec-old" }));
    api.authorize.mockResolvedValue(found("COMPLETED", { ecommerceId: "ec-old" }));
    rpc.mockResolvedValue({ data: confirmedReg("ec-old"), error: null });

    const result = await start();

    expect(result).toEqual({ ok: true, confirmed: confirmedReg("ec-old") });
    expect(api.createPayment).not.toHaveBeenCalled();
  });
});

describe("closeOpenButtonPayments", () => {
  it("is busy when ATH Móvil cannot be asked", async () => {
    api.findPayment.mockRejectedValue(new AthMovilApiError("Communication Error", null, 0));
    expect(await closeOpenButtonPayments(REG)).toEqual({ state: "busy" });
  });
});
