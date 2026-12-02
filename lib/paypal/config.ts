import "server-only";

/**
 * PayPal's settings, read from the environment on the server.
 *
 *   PAYPAL_CLIENT_ID       the REST app's client id (public: the browser's
 *                          PayPal buttons are loaded with it)
 *   PAYPAL_CLIENT_SECRET   its secret; never leaves the server
 *   PAYPAL_WEBHOOK_ID      the id PayPal gave the webhook registered for
 *                          /api/paypal/webhook, needed to verify deliveries
 *   PAYPAL_ENVIRONMENT     "sandbox" or "live"
 *
 * All four are required: with any missing, PayPal is simply not offered, and
 * the rest of checkout carries on without it.
 *
 * Sandbox and live apps have different ids and secrets: use the sandbox pair
 * everywhere but production. A live pair outside a production build switches
 * PayPal off, as a live Stripe key does (`lib/stripe/server.ts`), so a laptop
 * with the production `.env` copied in cannot take real money.
 */

export type PayPalEnvironment = "sandbox" | "live";

export type PayPalConfig = {
  clientId: string;
  clientSecret: string;
  environment: PayPalEnvironment;
  /** Null without one: the webhook then refuses every delivery. */
  webhookId: string | null;
};

/** What the browser needs to load PayPal's buttons. */
export type PayPalClientConfig = {
  clientId: string;
  /** The SDK's name for each environment. */
  environment: "sandbox" | "production";
};

/** "sandbox" or "live" as written; null for anything else, including unset. */
export function paypalEnvironment(
  value: string | undefined = process.env.PAYPAL_ENVIRONMENT,
): PayPalEnvironment | null {
  const v = value?.trim().toLowerCase();
  return v === "live" || v === "sandbox" ? v : null;
}

export function isLiveOutsideProduction(
  environment: PayPalEnvironment,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return environment === "live" && nodeEnv !== "production";
}

let warned = false;

/**
 * PayPal's settings, or null when PayPal payments cannot run. PayPal is on
 * only with every one of its variables set — the client id and secret, the
 * webhook id, and an environment spelled out as "sandbox" or "live" — so a
 * deploy with some of them missing offers no PayPal rather than one that
 * talks to the wrong environment or never hears about refunds and disputes.
 * It is also off without the Supabase service role, which confirms a paid
 * sign-up, and with live keys outside production.
 */
export function getPayPalConfig(): PayPalConfig | null {
  const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
  const clientSecret = process.env.PAYPAL_CLIENT_SECRET?.trim();
  const webhookId = process.env.PAYPAL_WEBHOOK_ID?.trim();
  const environment = paypalEnvironment();
  if (
    !clientId ||
    !clientSecret ||
    !webhookId ||
    !environment ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY
  ) {
    return null;
  }

  if (isLiveOutsideProduction(environment)) {
    if (!warned) {
      warned = true;
      console.warn(
        "PAYPAL_ENVIRONMENT is live outside production: PayPal payments are " +
          "off. Use the sandbox app's keys locally.",
      );
    }
    return null;
  }

  return {
    clientId,
    clientSecret,
    environment,
    webhookId,
  };
}

export function hasPayPalEnv(): boolean {
  return getPayPalConfig() !== null;
}

export function paypalClientConfig(): PayPalClientConfig | null {
  const config = getPayPalConfig();
  if (!config) return null;
  return {
    clientId: config.clientId,
    environment: config.environment === "live" ? "production" : "sandbox",
  };
}

export function apiBase(environment: PayPalEnvironment): string {
  return environment === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
}

/** PayPal takes amounts as strings with two decimals: 25 → "25.00". */
export function toPayPalAmount(amount: number): string {
  return (Math.round(amount * 100) / 100).toFixed(2);
}

/** Back from PayPal's string, in dollars; NaN when it is not a number. */
export function fromPayPalAmount(value: string | undefined | null): number {
  return value == null || value.trim() === "" ? Number.NaN : Number(value);
}
