"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import { Badge, Eyebrow } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { useFormat, useT } from "@/components/i18n/provider";
import { useToast } from "@/components/ui/toast";
import {
  MAX_REFERENCE_LENGTH,
  REVIEW_HOURS,
  athMovilPhone,
  type AthMovilAccount,
} from "@/lib/ath-movil/config";
import { SELF_PROFILE_PATH } from "@/lib/auth/routes";
import {
  cancelAthMovilButtonPaymentAction,
  checkAthMovilButtonPaymentAction,
  startAthMovilButtonPaymentAction,
  type AthMovilButtonCheck,
  type AthMovilButtonStart,
  type AthMovilSubmission,
  type ConfirmedSignUp,
} from "@/lib/events/registrations";
import type { RunningEvent } from "@/lib/types";

/**
 * Paying with ATH Móvil: the instructions on the payment step, and the screen
 * a runner sees while the organizer checks the payment by hand. See
 * `lib/ath-movil/config.ts` for how the pieces fit.
 */

export function AthMovilInstructions({
  account,
  amount,
  code,
  reference,
  onReferenceChange,
  error,
}: {
  /** The event's ATH Móvil Business account: where the money goes. */
  account: AthMovilAccount;
  /** What the database priced the sign-up at: the exact amount to send. */
  amount: number;
  code: string;
  reference: string;
  onReferenceChange: (value: string) => void;
  error?: string;
}) {
  const t = useT();
  const fmt = useFormat();
  const qr = account.qrUrl;
  const { path } = account;

  return (
    <div className="border-2 border-line">
      <div className="grid gap-6 p-5 sm:grid-cols-[auto_1fr] sm:items-center sm:p-7">
        {qr ? (
          <div className="mx-auto w-full max-w-72 shrink-0 bg-white p-3 sm:mx-0 sm:w-72">
            {/* Served from Storage: next/image would need its host
                configured as a remote pattern. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qr}
              alt={t("register.athMovil.qrAlt", { path })}
              width={264}
              height={264}
              className="block h-auto w-full"
            />
          </div>
        ) : null}
        <dl className="grid gap-4">
          <div>
            <dt>
              <Eyebrow>{t("register.athMovil.sendExactly")}</Eyebrow>
            </dt>
            <dd className="mt-1 font-display text-4xl font-black text-neon-yellow tabular-nums">
              {fmt.money(amount)}
            </dd>
          </div>
          <div>
            <dt>
              <Eyebrow>{t("register.athMovil.businessPath")}</Eyebrow>
            </dt>
            <dd className="mt-1">
              <CopyPath path={path} />
            </dd>
          </div>
          <div>
            <dt>
              <Eyebrow>{t("register.athMovil.yourCode")}</Eyebrow>
            </dt>
            <dd
              translate="no"
              className="mt-1 font-mono text-xl font-bold text-neon-lime"
            >
              {code}
            </dd>
          </div>
        </dl>
      </div>

      <ol className="grid list-none gap-4 border-t-2 border-line p-5 text-[15px] leading-relaxed text-fg-muted sm:p-7">
        {(
          [
            t(qr ? "register.athMovil.step1Qr" : "register.athMovil.step1", {
              path,
            }),
            t("register.athMovil.step2", { amount: fmt.money(amount) }),
            t("register.athMovil.step3", { code }),
            t("register.athMovil.step4"),
          ] as const
        ).map((text, i) => (
          <li key={i} className="flex gap-4">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center bg-neon-lime font-mono text-[13px] font-bold text-ink"
            >
              {i + 1}
            </span>
            <span>{text}</span>
          </li>
        ))}
      </ol>

      <div className="border-t-2 border-line p-5 sm:p-7">
        <Field
          label={t("register.athMovil.reference")}
          hint={t("register.athMovil.referenceHint")}
          error={error}
          className="max-w-sm"
        >
          {(p) => (
            <Input
              {...p}
              name="ath-movil-reference"
              value={reference}
              maxLength={MAX_REFERENCE_LENGTH}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("register.athMovil.referencePlaceholder")}
              onChange={(e) => onReferenceChange(e.target.value)}
            />
          )}
        </Field>
      </div>

      <p className="border-t-2 border-line bg-carbon p-5 text-[14px] leading-relaxed text-fg-muted sm:p-7">
        <strong className="text-fg">
          {t("register.athMovil.reviewTitle", { hours: REVIEW_HOURS })}
        </strong>{" "}
        {t("register.athMovil.reviewBody")}
      </p>
    </div>
  );
}

/**
 * The business path as a button: tapping it copies the path so the runner can
 * paste it into ATH Móvil's business search.
 */
function CopyPath({ path }: { path: string }) {
  const t = useT();
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
    } catch {
      toast({
        title: t("share.failedTitle"),
        body: t("share.failedBody"),
        tone: "danger",
      });
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={copy}
        aria-label={t("register.athMovil.copyPath", { path })}
        className="group inline-flex max-w-full items-baseline gap-3 text-left"
      >
        <span
          translate="no"
          className="font-mono text-xl font-bold break-all underline decoration-line-strong decoration-dotted underline-offset-4 transition-colors group-hover:decoration-fg-dim"
        >
          {path}
        </span>
        <span
          aria-hidden="true"
          className={`shrink-0 font-mono text-[11px] tracking-wider uppercase transition-colors ${
            copied ? "text-neon-lime" : "text-fg-dim group-hover:text-fg"
          }`}
        >
          {copied ? t("register.athMovil.copied") : t("register.athMovil.copy")}
        </span>
      </button>
      {/* Outside the button: its aria-label hides its contents, so a live
          region in there is announced unreliably. */}
      <span role="status" className="sr-only">
        {copied ? t("register.athMovil.copied") : ""}
      </span>
    </>
  );
}

/** The register page once the runner has said they sent the money. */
export function AthMovilUnderReview({
  event,
  submission,
}: {
  event: RunningEvent;
  submission: AthMovilSubmission;
}) {
  const t = useT();
  const fmt = useFormat();

  return (
    <div className="mx-auto grid max-w-5xl items-start gap-10 px-4 py-14 sm:px-8 lg:grid-cols-[1fr_420px] lg:gap-12 lg:py-24">
      <section>
        <Badge tone="yellow">{t("register.athMovil.pendingBadge")}</Badge>
        <h1 className="mt-7 font-display text-5xl leading-[0.9] font-black tracking-[-0.03em] uppercase sm:text-6xl">
          {t("register.athMovil.pendingTitle")}
        </h1>
        <p className="mt-6 font-display text-2xl font-extrabold uppercase">
          {event.name}
        </p>
        <p className="mt-5 max-w-xl text-[15px] leading-relaxed text-fg-muted">
          {t("register.athMovil.pendingBody", {
            hours: REVIEW_HOURS,
            email: submission.email,
          })}
        </p>
        <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
          <Button href={`/events/${event.slug}`} size="lg">
            {t("register.backToEvent")}
          </Button>
          <Button href={SELF_PROFILE_PATH} variant="outline" size="lg">
            {t("account.profile")}
          </Button>
        </div>
      </section>

      <aside className="lg:mt-2">
        <dl className="border-2 border-line bg-carbon">
          {(
            [
              [t("register.athMovil.amountSent"), fmt.money(submission.amount)],
              [t("register.athMovil.reference"), submission.reference],
              [t("register.athMovil.yourCode"), submission.code],
              [t("register.athMovil.businessPath"), submission.path || "—"],
            ] as const
          ).map(([label, value]) => (
            <div
              key={label}
              className="flex items-baseline justify-between gap-4 border-b-2 border-line px-5 py-4 last:border-b-0"
            >
              <dt>
                <Eyebrow>{label}</Eyebrow>
              </dt>
              <dd translate="no" className="font-mono text-[15px] font-bold tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-5 text-[13px] leading-relaxed text-fg-dim">
          {t("register.athMovil.pendingHelp")}
        </p>
      </aside>
    </div>
  );
}

/** What the payment step's main button does while the Payment Button is shown. */
export type AthMovilButtonHandle = {
  /**
   * Push the payment to the runner's phone and wait for it: resolves once it
   * is confirmed, ends, or the runner gives up.
   */
  start: () => Promise<void>;
};

/** How often the payment step asks where a pushed payment stands. */
const POLL_MS = 3000;
/** How long past its expiry the page keeps asking before it stops waiting. */
const GRACE_MS = 90_000;

type Phase =
  | { kind: "idle" }
  | { kind: "waiting"; ecommerceId: string; expiresAt: number }
  /** `slow`: still no word from ATH Móvil after the payment's expiry. */
  | { kind: "ended"; reason: "cancelled" | "expired" | "failed" | "slow" };

/**
 * Paying with ATH Móvil when the event's account has Payment Button keys:
 * the runner types the phone their ATH Móvil is on, ATH Móvil pushes the
 * payment to it, and this waits — asking the server every few seconds —
 * until they approve it there. The sign-up is confirmed on the server, not
 * here; this only hears about it. The hand-sent instructions are one tap
 * away throughout (`onFallback`).
 */
export function AthMovilButtonPayment({
  ref,
  registrationId,
  account,
  amount,
  defaultPhone,
  onConfirmed,
  onFallback,
  onError,
}: {
  ref: Ref<AthMovilButtonHandle>;
  registrationId: string;
  account: AthMovilAccount;
  amount: number;
  /** The phone on the sign-up: most runners' ATH Móvil is on it. */
  defaultPhone: string;
  onConfirmed: (signUp: ConfirmedSignUp) => void;
  /** Show the hand-sent instructions instead; `error` says why, if anything went wrong. */
  onFallback: (error?: string) => void;
  /** A key under `register.errors`. */
  onError: (key: string) => void;
}) {
  const t = useT();
  const fmt = useFormat();
  const [phone, setPhone] = useState(defaultPhone);
  const [phoneError, setPhoneError] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [cancelling, setCancelling] = useState(false);
  /** The payment being waited on; cleared to stop the wait. */
  const active = useRef<string | null>(null);

  // Leaving the step stops the wait. The payment itself is left to the
  // server: the sweep settles it, or the next attempt withdraws it.
  useEffect(() => () => void (active.current = null), []);

  /** Act on an answer; true when the wait is over. */
  function settle(check: AthMovilButtonCheck): boolean {
    switch (check.state) {
      case "confirmed":
        active.current = null;
        onConfirmed(check.confirmed);
        return true;
      case "ended":
        active.current = null;
        setPhase({ kind: "ended", reason: check.reason });
        return true;
      case "failed":
        active.current = null;
        setPhase({ kind: "ended", reason: "failed" });
        onError(check.error);
        return true;
      default:
        return false;
    }
  }

  async function wait(ecommerceId: string, expiresAt: number) {
    while (active.current === ecommerceId) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (active.current !== ecommerceId) return;
      const check = await checkAthMovilButtonPaymentAction(ecommerceId).catch(
        (): AthMovilButtonCheck => ({ state: "unknown" }),
      );
      if (active.current !== ecommerceId) return;
      if (settle(check)) return;
      if (Date.now() > expiresAt + GRACE_MS) {
        active.current = null;
        setPhase({ kind: "ended", reason: "slow" });
        return;
      }
    }
  }

  useImperativeHandle(ref, () => ({
    async start() {
      if (active.current) return;
      const typed = athMovilPhone(phone);
      if (!typed) {
        setPhoneError(true);
        requestAnimationFrame(() => {
          const field = document.querySelector<HTMLElement>('[name="ath-movil-phone"]');
          field?.scrollIntoView({ behavior: "smooth", block: "center" });
          field?.focus({ preventScroll: true });
        });
        return;
      }
      setPhoneError(false);

      const started = await startAthMovilButtonPaymentAction(registrationId, typed).catch(
        (): AthMovilButtonStart => ({ ok: false, error: "registrationFailed" }),
      );
      if (!started.ok) {
        if (started.fallback) return onFallback(started.error);
        if (started.error === "athMovilPhoneInvalid") return setPhoneError(true);
        return onError(started.error ?? "registrationFailed");
      }
      if ("confirmed" in started) return onConfirmed(started.confirmed);

      const expiresAt = new Date(started.expiresAt).getTime();
      active.current = started.ecommerceId;
      setPhase({ kind: "waiting", ecommerceId: started.ecommerceId, expiresAt });
      await wait(started.ecommerceId, expiresAt);
    },
  }));

  async function cancel() {
    if (phase.kind !== "waiting") return;
    setCancelling(true);
    const check = await cancelAthMovilButtonPaymentAction(phase.ecommerceId).catch(
      (): AthMovilButtonCheck => ({ state: "unknown" }),
    );
    setCancelling(false);
    // Still pending, or unreadable: keep waiting rather than claim it stopped.
    settle(check);
  }

  if (phase.kind === "waiting") {
    return (
      <div className="border-2 border-neon-lime">
        <div className="grid gap-5 p-5 sm:p-7">
          <p role="status" className="font-display text-2xl font-black uppercase">
            {t("register.athMovil.button.waitingTitle")}
          </p>
          <p className="text-[15px] leading-relaxed text-fg-muted">
            {t("register.athMovil.button.waitingBody", {
              amount: fmt.money(amount),
              business: account.label,
            })}
          </p>
          <Countdown until={phase.expiresAt} />
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t-2 border-line p-5 sm:p-7">
          <Button
            variant="outline"
            size="md"
            disabled={cancelling}
            aria-busy={cancelling}
            onClick={() => void cancel()}
          >
            {cancelling
              ? t("register.athMovil.button.cancelling")
              : t("register.athMovil.button.cancel")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="border-2 border-line">
      {phase.kind === "ended" ? (
        <p
          role="alert"
          className="border-b-2 border-danger p-5 text-[15px] leading-relaxed text-fg sm:p-7"
        >
          {t(`register.athMovil.button.ended.${phase.reason}`)}
        </p>
      ) : null}
      <div className="grid gap-6 p-5 sm:p-7">
        <dl>
          <dt>
            <Eyebrow>{t("register.athMovil.sendExactly")}</Eyebrow>
          </dt>
          <dd className="mt-1 font-display text-4xl font-black text-neon-yellow tabular-nums">
            {fmt.money(amount)}
          </dd>
        </dl>
        <p className="text-[15px] leading-relaxed text-fg-muted">
          {t("register.athMovil.button.intro", { business: account.label })}
        </p>
        <Field
          label={t("register.athMovil.button.phone")}
          hint={t("register.athMovil.button.phoneHint")}
          error={phoneError ? t("register.errors.athMovilPhoneInvalid") : undefined}
          className="max-w-sm"
        >
          {(p) => (
            <Input
              {...p}
              name="ath-movil-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              value={phone}
              maxLength={30}
              placeholder="787-555-0148"
              onChange={(e) => {
                setPhone(e.target.value);
                if (athMovilPhone(e.target.value)) setPhoneError(false);
              }}
            />
          )}
        </Field>
      </div>
      <p className="border-t-2 border-line bg-carbon p-5 text-[14px] leading-relaxed text-fg-muted sm:p-7">
        {t("register.athMovil.button.manualPre")}{" "}
        <button
          type="button"
          onClick={() => onFallback()}
          className="font-semibold text-neon-lime underline underline-offset-4"
        >
          {t("register.athMovil.button.manualLink")}
        </button>
      </p>
    </div>
  );
}

/** Minutes and seconds left to approve the payment. */
function Countdown({ until }: { until: number }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.round((until - now) / 1000));
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <p className="text-[13px] text-fg-dim">
      {t("register.athMovil.button.timeLeft")}{" "}
      <span className="font-mono text-[15px] font-bold text-fg tabular-nums">{time}</span>
    </p>
  );
}
