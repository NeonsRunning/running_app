import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** When PayPal switches on: only with every one of its variables set. */

vi.mock("server-only", () => ({}));

const { getPayPalConfig, paypalClientConfig, paypalEnvironment } = await import("./config");

const ALL = {
  PAYPAL_CLIENT_ID: "pp-client",
  PAYPAL_CLIENT_SECRET: "pp-secret",
  PAYPAL_WEBHOOK_ID: "wh-1",
  PAYPAL_ENVIRONMENT: "sandbox",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
};

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value as string);
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setEnv(ALL);
  vi.stubEnv("NODE_ENV", "test");
});
afterEach(() => vi.unstubAllEnvs());

describe("getPayPalConfig", () => {
  it("is on with every variable set", () => {
    expect(getPayPalConfig()).toEqual({
      clientId: "pp-client",
      clientSecret: "pp-secret",
      webhookId: "wh-1",
      environment: "sandbox",
    });
    expect(paypalClientConfig()).toEqual({ clientId: "pp-client", environment: "sandbox" });
  });

  it.each(Object.keys(ALL))("is off without %s", (key) => {
    vi.stubEnv(key, "");
    expect(getPayPalConfig()).toBeNull();
    expect(paypalClientConfig()).toBeNull();
  });

  it("is off with an environment that is neither sandbox nor live", () => {
    vi.stubEnv("PAYPAL_ENVIRONMENT", "production");
    expect(getPayPalConfig()).toBeNull();
  });

  it("is off with live keys outside a production build", () => {
    vi.stubEnv("PAYPAL_ENVIRONMENT", "live");
    expect(getPayPalConfig()).toBeNull();
  });

  it("runs live in a production build, and tells the browser so", () => {
    vi.stubEnv("PAYPAL_ENVIRONMENT", "Live");
    vi.stubEnv("NODE_ENV", "production");
    expect(getPayPalConfig()?.environment).toBe("live");
    expect(paypalClientConfig()?.environment).toBe("production");
  });
});

describe("paypalEnvironment", () => {
  it.each([
    ["sandbox", "sandbox"],
    [" LIVE ", "live"],
    ["", null],
    ["prod", null],
  ])("reads %j as %j", (value, expected) => {
    expect(paypalEnvironment(value)).toBe(expected);
  });
});
