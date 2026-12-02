"use client";

import {
  INSTANCE_LOADING_STATE,
  PayPalOneTimePaymentButton,
  PayPalProvider,
  usePayPal,
} from "@paypal/react-paypal-js/sdk-v6";
import { useRef, useState } from "react";

import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import {
  capturePayPalOrderAction,
  startPayPalOrderAction,
  type ConfirmedSignUp,
} from "@/lib/events/registrations";
import type { PayPalClientConfig } from "@/lib/paypal/config";

/**
 * Paying with PayPal on the payment step: PayPal's own button, which opens
 * PayPal's window for the runner to log in and approve the amount. See
 * `lib/paypal/payments.ts` for what the server does around it.
 *
 * Clicking it asks the server for an order (`startPayPalOrderAction`); the
 * runner approves it in PayPal's window; `onApprove` then has the server take
 * the money and confirm the sign-up (`capturePayPalOrderAction`). The button
 * is the payment step's call to action, so the flow's own Complete button
 * steps aside while PayPal is chosen: PayPal's window only opens from a click
 * on PayPal's button.
 */

/** Thrown out of `createOrder` once the runner has been told why. */
class Handled extends Error {}

export function PayPalPayment({
  registrationId,
  amount,
  config,
  onConfirmed,
  onError,
}: {
  registrationId: string;
  /** What the database priced the sign-up at: the amount PayPal shows. */
  amount: number;
  config: PayPalClientConfig;
  onConfirmed: (signUp: ConfirmedSignUp) => void;
  /** A key under `register.errors`. */
  onError: (key: string) => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const locale = useLocale();

  return (
    <div className="border-2 border-line">
      <div className="p-5 sm:p-7">
        <p className="font-mono text-[11px] tracking-[0.14em] text-fg-faint uppercase">
          {t("register.paypal.amount")}
        </p>
        <p className="mt-1 font-display text-4xl font-black tracking-[-0.03em] text-neon-yellow tabular-nums">
          {fmt.money(amount)}
        </p>
        <p className="mt-3 text-[15px] leading-relaxed text-fg-dim">
          {t("register.paypal.instructions")}
        </p>
        <div className="mt-6 max-w-md">
          <PayPalProvider
            clientId={config.clientId}
            environment={config.environment}
            components={["paypal-payments"]}
            pageType="checkout"
            locale={locale === "es" ? "es_US" : "en_US"}
          >
            <PayPalButton
              registrationId={registrationId}
              onConfirmed={onConfirmed}
              onError={onError}
            />
          </PayPalProvider>
        </div>
      </div>
    </div>
  );
}

function PayPalButton({
  registrationId,
  onConfirmed,
  onError,
}: {
  registrationId: string;
  onConfirmed: (signUp: ConfirmedSignUp) => void;
  onError: (key: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const { loadingStatus } = usePayPal();
  /** Taking the money: the button must not open a second window meanwhile. */
  const [capturing, setCapturing] = useState(false);
  /** Captured, and PayPal is still clearing it. */
  const [clearing, setClearing] = useState(false);
  // An error already shown by `createOrder`, which the SDK reports again.
  const handled = useRef(false);

  if (loadingStatus === INSTANCE_LOADING_STATE.REJECTED) {
    return (
      <p role="alert" className="text-[15px] text-danger">
        {t("register.paypal.unavailable")}
      </p>
    );
  }
  if (loadingStatus !== INSTANCE_LOADING_STATE.RESOLVED) {
    return (
      <p role="status" className="text-[14px] text-fg-muted">
        {t("register.paypal.loading")}
      </p>
    );
  }

  if (clearing) {
    return (
      <p role="status" className="border-2 border-neon-yellow p-5 text-[15px] leading-relaxed text-fg">
        {t("register.paypal.clearing")}
      </p>
    );
  }

  return (
    <>
      <PayPalOneTimePaymentButton
        type="pay"
        disabled={capturing}
        createOrder={async () => {
          handled.current = false;
          let started;
          try {
            started = await startPayPalOrderAction(registrationId, locale);
          } catch {
            started = { ok: false as const, error: "paymentPayPalFailed" };
          }
          if (!started.ok) {
            handled.current = true;
            onError(started.error);
            throw new Handled(started.error);
          }
          if ("confirmed" in started) {
            // Paid another way already: nothing to approve.
            handled.current = true;
            onConfirmed(started.confirmed);
            throw new Handled("confirmed");
          }
          return { orderId: started.orderId };
        }}
        onApprove={async ({ orderId }) => {
          setCapturing(true);
          try {
            const result = await capturePayPalOrderAction(orderId);
            if (result.state === "confirmed") onConfirmed(result.confirmed);
            else if (result.state === "processing") setClearing(true);
            else onError(result.error);
          } catch {
            onError("paymentPayPalUnconfirmed");
          } finally {
            setCapturing(false);
          }
        }}
        onError={(err) => {
          if (handled.current || err instanceof Handled) return;
          console.error("PayPal checkout failed:", err);
          onError("paymentPayPalFailed");
        }}
      />
      {capturing ? (
        <p role="status" className="mt-4 text-[14px] text-fg-muted">
          {t("register.paypal.capturing")}
        </p>
      ) : null}
    </>
  );
}
