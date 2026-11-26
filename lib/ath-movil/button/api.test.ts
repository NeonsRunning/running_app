import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { AthMovilApiError, authorize, createPayment, findPayment, refundPayment } = await import(
  "./api"
);

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
}

afterEach(() => fetchMock.mockReset());

const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

describe("createPayment", () => {
  it("opens a payment for the amount, to the runner's phone", async () => {
    answer({ status: "success", data: { ecommerceId: "ec-1", auth_token: "jwt" } });

    const opened = await createPayment({
      publicToken: "pub",
      total: 35.5,
      phoneNumber: "7875550148",
      timeoutSeconds: 600,
      metadata1: "NR-3F9A1C2D",
      metadata2: "3f9a1c2d-77b0-4e1a-9c3d-0123456789ab",
      item: { name: "Carrera del Sol", description: "NR-3F9A1C2D" },
    });

    expect(opened).toEqual({ ecommerceId: "ec-1", authToken: "jwt" });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://payments.athmovil.com/api/business-transaction/ecommerce/payment",
    );
    expect(sentBody()).toMatchObject({
      env: "production",
      publicToken: "pub",
      total: 35.5,
      subtotal: 35.5,
      timeout: 600,
      phoneNumber: "7875550148",
      items: [expect.objectContaining({ quantity: 1, price: 35.5 })],
    });
  });

  it("throws ATH Móvil's error code, without its locale prefix", async () => {
    answer({ status: "error", message: "Business is not active", errorcode: "error.code.en.BTRA_0009" }, 400);
    const err = await createPayment({
      publicToken: "pub",
      total: 1,
      phoneNumber: "7875550148",
      timeoutSeconds: 600,
      metadata1: "",
      metadata2: "",
      item: { name: "", description: "" },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AthMovilApiError);
    expect(err).toMatchObject({ code: "BTRA_0009", httpStatus: 400 });
  });
});

describe("findPayment and authorize", () => {
  it("sends the payment's token as the bearer", async () => {
    answer({ status: "success", data: { ecommerceStatus: "OPEN", ecommerceId: "ec-1" } });
    await findPayment({ publicToken: "pub", ecommerceId: "ec-1", authToken: "jwt" });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer jwt" });
    expect(sentBody()).toEqual({ ecommerceId: "ec-1", publicToken: "pub" });
  });

  it("treats an answer that is not JSON as an error", async () => {
    answer("<html>Bad gateway</html>", 502);
    await expect(authorize("jwt")).rejects.toMatchObject({ httpStatus: 502, code: null });
  });

  it("treats a network failure as an error with no status", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(authorize("jwt")).rejects.toMatchObject({ httpStatus: 0 });
  });
});

describe("refundPayment", () => {
  it("refunds with both keys and returns the refund's reference", async () => {
    answer({
      status: "success",
      data: { refund: { status: "COMPLETED", referenceNumber: "rf-1" } },
    });
    const done = await refundPayment({
      publicToken: "pub",
      privateToken: "priv",
      referenceNumber: "ref-1",
      amount: 35,
      message: "Neons Running NR-3F9A1C2D and a message that runs well past fifty characters",
    });
    expect(done).toEqual({ referenceNumber: "rf-1" });
    expect(sentBody()).toMatchObject({ privateToken: "priv", amount: 35 });
    expect(sentBody().message).toHaveLength(50);
  });

  it("fails a refund ATH Móvil did not complete", async () => {
    answer({ status: "success", data: { refund: { status: "FAILED" } } });
    await expect(
      refundPayment({
        publicToken: "pub",
        privateToken: "priv",
        referenceNumber: "ref-1",
        amount: 35,
        message: "",
      }),
    ).rejects.toBeInstanceOf(AthMovilApiError);
  });
});
