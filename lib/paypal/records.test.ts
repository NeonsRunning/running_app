import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Refunds and disputes PayPal reports, written onto the sign-up they paid
 * for. Supabase is a stand-in that records what was asked of it.
 */

const updates: { patch: unknown; calls: unknown[][] }[] = [];
const rpc = vi.fn();
const logCritical = vi.fn();
let updated: { amount: number }[] = [];

function from() {
  const entry = { patch: null as unknown, calls: [] as unknown[][] };
  const q = {
    update: (patch: unknown) => ((entry.patch = patch), updates.push(entry), q),
    eq: (...a: unknown[]) => (entry.calls.push(["eq", ...a]), q),
    in: (...a: unknown[]) => (entry.calls.push(["in", ...a]), q),
    lte: (...a: unknown[]) => (entry.calls.push(["lte", ...a]), q),
    select: () => q,
    then: (resolve: (v: unknown) => void) =>
      resolve({ data: updated, error: null }),
  };
  return q;
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from, rpc }) }));
vi.mock("@/lib/log", () => ({ logCritical }));

const { disputeStatus, recordPayPalDispute, recordPayPalRefund, refundedCaptureId } =
  await import("./records");

beforeEach(() => {
  vi.clearAllMocks();
  updates.length = 0;
  updated = [{ amount: 35 }];
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("refundedCaptureId", () => {
  it("reads the capture from the refund's up link", () => {
    expect(
      refundedCaptureId({
        links: [
          { rel: "self", href: "https://api.paypal.com/v2/payments/refunds/REF-1" },
          { rel: "up", href: "https://api.paypal.com/v2/payments/captures/CAP-1" },
        ],
      }),
    ).toBe("CAP-1");
    expect(refundedCaptureId({ links: [] })).toBeNull();
  });
});

describe("recordPayPalRefund", () => {
  it("records a partial refund on the PayPal sign-up and keeps it", async () => {
    expect(await recordPayPalRefund("CAP-1", 10)).toBe(true);

    expect(updates[0].patch).toMatchObject({ amount_refunded: 10 });
    expect(updates[0].calls).toEqual(
      expect.arrayContaining([
        ["eq", "payment_reference", "CAP-1"],
        ["eq", "payment_method", "paypal"],
        ["lte", "amount_refunded", 10],
      ]),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cancels the sign-up once everything was given back", async () => {
    expect(await recordPayPalRefund("CAP-1", 35)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("cancel_unpaid_paypal_registration", {
      p_capture_id: "CAP-1",
    });
  });

  it("cancels on a reversal, whatever the total says", async () => {
    await recordPayPalRefund("CAP-1", 5, true);
    expect(rpc).toHaveBeenCalledWith("cancel_unpaid_paypal_registration", {
      p_capture_id: "CAP-1",
    });
  });

  it("leaves a capture that confirmed nothing alone", async () => {
    updated = [];
    expect(await recordPayPalRefund("CAP-9", 35)).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("disputeStatus", () => {
  it.each([
    [{ status: "WAITING_FOR_SELLER_RESPONSE" }, "needs_response"],
    [{ status: "UNDER_REVIEW" }, "under_review"],
    [{ status: "OPEN" }, "under_review"],
    [{ status: "RESOLVED", dispute_outcome: { outcome_code: "RESOLVED_BUYER_FAVOUR" } }, "lost"],
    [{ status: "RESOLVED", dispute_outcome: { outcome_code: "ACCEPTED" } }, "lost"],
    [{ status: "RESOLVED", dispute_outcome: { outcome_code: "RESOLVED_SELLER_FAVOUR" } }, "won"],
    [{ status: "RESOLVED", dispute_outcome: { outcome_code: "CANCELED_BY_BUYER" } }, "won"],
  ])("maps %j to %s", (resource, expected) => {
    expect(disputeStatus(resource)).toBe(expected);
  });
});

describe("recordPayPalDispute", () => {
  const dispute = (status: string, outcome?: string) => ({
    dispute_id: "PP-D-1",
    create_time: "2026-12-01T12:00:00Z",
    status,
    dispute_outcome: outcome ? { outcome_code: outcome } : undefined,
    disputed_transactions: [{ seller_transaction_id: "CAP-1" }],
  });

  it("records an open dispute loudly and keeps the sign-up", async () => {
    expect(await recordPayPalDispute(dispute("WAITING_FOR_SELLER_RESPONSE"))).toBe(true);

    expect(updates[0].patch).toEqual({
      disputed_at: "2026-12-01T12:00:00Z",
      dispute_status: "needs_response",
    });
    expect(logCritical).toHaveBeenCalledWith(
      "PAYPAL_PAYMENT_DISPUTED",
      expect.any(String),
      expect.objectContaining({ captures: ["CAP-1"] }),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("cancels the sign-up when the dispute is lost", async () => {
    await recordPayPalDispute(dispute("RESOLVED", "RESOLVED_BUYER_FAVOUR"));
    expect(rpc).toHaveBeenCalledWith("cancel_unpaid_paypal_registration", {
      p_capture_id: "CAP-1",
    });
  });

  it("ignores a dispute that names no capture", async () => {
    expect(await recordPayPalDispute({ status: "OPEN" })).toBe(true);
    expect(updates).toHaveLength(0);
  });
});
