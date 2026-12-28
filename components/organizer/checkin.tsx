"use client";

import { Link } from "@/components/i18n/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Badge, Eyebrow } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { focusElement } from "@/components/ui/focus";
import { useToast } from "@/components/ui/toast";
import { useFormat, useT } from "@/components/i18n/provider";
import { cn } from "@/lib/cn";
import type { Translate } from "@/lib/i18n/translate";
import { distanceLabel, genderLabel } from "@/lib/i18n/labels";
import { setCheckedInAction } from "@/lib/events/check-in";
import {
  PAYMENT_REVIEW_ANCHOR,
  reconcileTaps,
  type CheckInTap,
} from "@/lib/events/check-in-station";
import type { CheckInList, CheckInRunner } from "@/lib/events/organizer";

/**
 * Race-day check-in. Designed for one thumb, in sunlight, by a volunteer who
 * has never seen the app: oversized targets, very high contrast, one decision
 * per screen, and no destructive action without a visible undo.
 *
 * A tap shows at once and saves behind it. The list refreshes from the
 * server once the taps pause, which also brings in runners checked in on
 * another phone — not after every tap: a refresh reads every runner, and on
 * race-morning cellular it would hold up the next one.
 */
const REFRESH_AFTER_MS = 15_000;

export function CheckInStation({ list }: { list: CheckInList }) {
  const { event, runners: initial } = list;
  const router = useRouter();
  const { toast } = useToast();
  const t = useT();
  const fmt = useFormat();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The refresh after a save counts as busy too: a tap while it is on its
  // way could be overtaken by it.
  const [refreshing, startRefresh] = useTransition();
  const busy = saving || refreshing;
  // Taps the list may not show yet: registration id → the tap.
  const [pending, setPending] = useState<ReadonlyMap<string, CheckInTap>>(new Map());

  // One refresh after the last save, however many came before it.
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A refresh is waiting on the timer: the list on screen predates the last
  // save. Not part of `busy` — the buttons stay usable while it waits.
  const [refreshDue, setRefreshDue] = useState(false);
  function refreshSoon() {
    clearTimeout(refreshTimer.current);
    setRefreshDue(true);
    refreshTimer.current = setTimeout(() => {
      // Batched with the transition's pending flag, so no render sees the
      // stale list as settled in between.
      setRefreshDue(false);
      startRefresh(() => router.refresh());
    }, REFRESH_AFTER_MS);
  }
  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  // A refreshed list drops the taps it has caught up with. One read before
  // a later tap was saved keeps that tap on screen (see reconcileTaps). The
  // list only counts as newer than a saved tap once the refresh that follows
  // the save has landed: until then it is the list from before the tap, and
  // letting it win would flip the screen back to "Check in".
  const settled = !busy && !refreshDue;
  const [seen, setSeen] = useState({ initial, settled });
  if (seen.initial !== initial || seen.settled !== settled) {
    setSeen({ initial, settled });
    setPending((prev) => reconcileTaps(prev, initial, settled));
  }

  const people = useMemo(
    () =>
      initial.map((p) => {
        const tap = pending.get(p.id);
        return tap ? { ...p, checkedInAt: tap.checkedInAt } : p;
      }),
    [initial, pending],
  );

  const active = people.find((p) => p.id === activeId) ?? null;

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    // A child is also found by the adult who signed them up.
    return people.filter((p) =>
      `${p.name} ${p.bib ?? ""} ${p.guardianName ?? ""}`.toLowerCase().includes(q),
    );
  }, [people, query]);
  const matches = found.slice(0, MAX_MATCHES);

  // What the search found, read out as the list changes under the field.
  const searchStatus = !query.trim()
    ? ""
    : found.length === 0
      ? t("checkin.noRunner", { query })
      : found.length > MAX_MATCHES
        ? t("checkin.matchesCapped", {
            shown: fmt.number(MAX_MATCHES),
            count: fmt.number(found.length),
          })
        : t(found.length === 1 ? "checkin.matchOne" : "checkin.matchMany", {
            count: fmt.number(found.length),
          });

  // Picking a runner swaps the whole screen, and the button picked goes with
  // it: move to the runner's name, so the new screen is read from the top.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (activeId) focusElement(headingRef.current, "start");
  }, [activeId]);

  // Check in and Undo each replace themselves — with the checked-in panel,
  // or the Check in button again. Focus follows to what took their place.
  const checkInRef = useRef<HTMLButtonElement>(null);
  const nextRunnerRef = useRef<HTMLButtonElement>(null);
  function focusAfterTap(checkedIn: boolean) {
    requestAnimationFrame(() => {
      const el = checkedIn ? nextRunnerRef.current : checkInRef.current;
      // Check in stays disabled while an undo saves: the name, then.
      if (el && !el.disabled) focusElement(el);
      else focusElement(headingRef.current, "start");
    });
  }

  // Runners whose payment is still under review are listed, not counted.
  const confirmed = people.filter((p) => !p.paymentUnderReview);
  const checkedIn = confirmed.filter((p) => p.checkedInAt).length;

  async function save(runner: CheckInRunner, checkIn: boolean) {
    setSaving(true);
    setPending((prev) =>
      new Map(prev).set(runner.id, {
        checkedInAt: checkIn ? new Date().toISOString() : null,
        saved: false,
      }),
    );
    focusAfterTap(checkIn);
    const result = await setCheckedInAction(runner.id, checkIn, runner.kind).catch(
      () => ({ ok: false, error: "checkInFailed" }) as const,
    );

    if (!result.ok) {
      setSaving(false);
      setPending((prev) => {
        const next = new Map(prev);
        next.delete(runner.id);
        return next;
      });
      focusAfterTap(!checkIn);
      toast({
        title: t("checkin.errors.title"),
        body: t(`checkin.errors.${result.error}`),
        tone: "danger",
      });
      // Taken off the race meanwhile: the list drops them.
      if (result.error === "registrationMissing") startRefresh(() => router.refresh());
      return;
    }

    // What the server kept: a second phone's earlier check-in keeps its time.
    setPending((prev) =>
      new Map(prev).set(runner.id, { checkedInAt: result.checkedInAt, saved: true }),
    );
    setSaving(false);
    refreshSoon();

    const name = runner.name;
    const bib = runner.bib;
    toast(
      checkIn
        ? {
            title: t("checkin.checkedInTitle"),
            body:
              bib === null
                ? t("checkin.checkedInBodyNoBib", { name })
                : t("checkin.checkedInBody", { name, bib }),
          }
        : {
            title: t("checkin.reversedTitle"),
            body:
              bib === null
                ? t("checkin.reversedBodyNoBib", { name })
                : t("checkin.reversedBody", { name, bib }),
            tone: "info",
          },
    );
  }

  /* ---------------- Participant screen ---------------- */
  if (active) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-2xl flex-col">
        <header className="flex items-center gap-3 border-b-2 border-line px-4 py-4">
          <button
            type="button"
            onClick={() => setActiveId(null)}
            className="flex h-12 w-12 shrink-0 items-center justify-center border-2 border-line-strong text-lg"
            aria-label={t("checkin.backToSearch")}
          >
            ←
          </button>
          <Eyebrow className="min-w-0 truncate">
            {t("checkin.eventCheckin", { event: event.name })}
          </Eyebrow>
        </header>

        <div className="flex-1 px-4 py-8">
          <div className="text-center">
            <Eyebrow className="tracking-[0.2em]">
              {t("checkin.bibNumber")}
            </Eyebrow>
            <p className="mt-2 font-display text-8xl leading-none font-black tracking-[-0.04em]">
              {active.bib ?? "—"}
            </p>
            <h1
              ref={headingRef}
              className="mt-5 font-display text-4xl font-black wrap-break-word uppercase"
            >
              {active.name}
            </h1>
            <p className="mt-2 font-mono text-sm tracking-[0.14em] text-fg-dim uppercase">
              {t("checkin.runnerMeta", {
                distance: distanceLabel(t, active.distance),
                age: active.age,
                gender: genderLabel(t, active.gender),
              })}
            </p>
            {active.guardianName ? (
              <p className="mt-2 text-base text-fg-muted">
                {t("checkin.withGuardian", { name: active.guardianName })}
              </p>
            ) : null}
          </div>

          <ul className="mt-9 border-t-2 border-line">
            <CheckRow label={t("checkin.registration")} t={t} />
            {active.paymentUnderReview ? (
              <CheckRow
                label={t("checkin.payment")}
                detail={t("checkin.paymentUnderReview")}
                attention
                t={t}
              />
            ) : (
              <CheckRow label={t("checkin.payment")} t={t} />
            )}
            {/* A mailed kit had the shirt in it: nothing to hand over. */}
            {active.kit !== "mailed"
              ? active.shirts.map((shirt, i) => (
                  // Which shirt to hand over: its size, and its design on a
                  // race with more than one.
                  <CheckRow key={i} label={t("checkin.shirtRow", { size: shirt })} t={t} />
                ))
              : null}
            {active.kit === "mailed" ? (
              <CheckRow
                label={t("checkin.kitRow")}
                detail={t("checkin.kitMailed")}
                t={t}
              />
            ) : active.kit === "notShipped" ? (
              <CheckRow
                label={t("checkin.kitRow")}
                detail={t("checkin.kitNotShipped")}
                attention
                t={t}
              />
            ) : null}
          </ul>

          {active.paymentUnderReview ? (
            <div className="mt-9 border-2 border-neon-yellow bg-neon-yellow/10 px-5 py-8 text-center">
              <p className="font-display text-3xl font-black text-neon-yellow uppercase">
                {t("checkin.reviewTitle")}
              </p>
              <p className="mt-3 text-sm text-fg-muted">
                {t("checkin.reviewBody", { name: active.name })}
              </p>
              <div className="mt-6 flex flex-col gap-3">
                <Button size="lg" onClick={() => setActiveId(null)}>
                  {t("checkin.nextRunner")}
                </Button>
                <Button
                  variant="outline"
                  size="md"
                  href={`/events/${event.slug}#${PAYMENT_REVIEW_ANCHOR}`}
                >
                  {t("checkin.openPaymentReview")}
                </Button>
              </div>
            </div>
          ) : active.checkedInAt ? (
            <div className="animate-pop-in mt-9 border-2 border-neon-lime bg-neon-lime/10 px-5 py-8 text-center">
              {/* Scales with the screen: "Registrado" is wider than a phone at 5xl. */}
              <p className="font-display text-[min(10vw,3rem)] leading-none font-black text-neon-lime uppercase">
                {t("checkin.checkedIn")}
              </p>
              <p className="mt-3 text-sm text-fg-muted">
                {t("checkin.clearedForStart", { name: active.name })}
              </p>
              <div className="mt-6 flex flex-col gap-3">
                <Button
                  ref={nextRunnerRef}
                  size="lg"
                  onClick={() => setActiveId(null)}
                >
                  {t("checkin.nextRunner")}
                </Button>
                <Button
                  variant="ghost"
                  size="md"
                  disabled={busy}
                  onClick={() => save(active, false)}
                >
                  {t("checkin.undoCheckin")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-9">
              <button
                ref={checkInRef}
                type="button"
                disabled={busy}
                aria-busy={busy}
                onClick={() => save(active, true)}
                className="min-h-24 w-full border-2 border-neon-lime bg-neon-lime text-center font-display text-4xl font-black tracking-[0.06em] text-ink uppercase transition-colors active:translate-y-px disabled:opacity-60"
              >
                {t("checkin.checkIn")}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ---------------- Search screen ---------------- */
  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col">
      <header className="flex items-center gap-3 border-b-2 border-line px-4 py-4">
        <Link
          href={`/events/${event.slug}`}
          className="flex h-12 w-12 shrink-0 items-center justify-center border-2 border-line-strong text-lg"
          aria-label={t("checkin.backToEvent")}
        >
          ←
        </Link>
        <div className="min-w-0">
          <Eyebrow>{t("checkin.title")}</Eyebrow>
          <h1 className="mt-0.5 truncate text-[15px] font-extrabold uppercase">
            {event.name}
          </h1>
        </div>
        <div className="flex-1" />
        <div className="text-right">
          <p className="font-display text-2xl leading-none font-black text-neon-lime">
            {fmt.number(checkedIn)}
          </p>
          <p className="font-mono text-[9px] tracking-[0.14em] text-fg-dim uppercase">
            {t("checkin.ofTotal", { total: fmt.number(confirmed.length) })}
          </p>
        </div>
      </header>

      <div className="flex-1 px-4 py-6">
        {people.length === 0 ? (
          <p className="border-2 border-dashed border-line px-4 py-8 text-center text-sm text-fg-dim">
            {t("checkin.noRunners")}
          </p>
        ) : (
          <>
            <Input
              type="search"
              inputMode="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("checkin.searchPlaceholder")}
              aria-label={t("checkin.searchAria")}
              className="min-h-14 text-lg"
            />

            {/* Always mounted, so each change is announced: a live region
                that appears with its text can go unread. */}
            <p role="status" className="sr-only">
              {searchStatus}
            </p>

            {query.trim() && matches.length === 0 ? (
              <p className="mt-5 border-2 border-dashed border-line px-4 py-8 text-center text-sm text-fg-dim">
                {t("checkin.noRunner", { query })}
              </p>
            ) : null}

            <ul className="mt-4">
              {matches.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setActiveId(p.id)}
                    className="flex min-h-16 w-full items-center gap-4 border-b-2 border-line px-2 py-3 text-left hover:bg-carbon"
                  >
                    <span className="font-mono text-lg tabular-nums text-fg-dim">
                      {p.bib ?? "—"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-bold">{p.name}</span>
                      <span className="block font-mono text-[11px] text-fg-dim">
                        {p.shirts.length > 0
                          ? t("checkin.listMeta", {
                              distance: distanceLabel(t, p.distance),
                              shirt: p.shirts.join(", "),
                            })
                          : distanceLabel(t, p.distance)}
                      </span>
                      {p.guardianName ? (
                        <span className="block truncate text-[12px] text-fg-dim">
                          {t("checkin.withGuardian", { name: p.guardianName })}
                        </span>
                      ) : null}
                    </span>
                    {p.paymentUnderReview ? (
                      <Badge tone="yellow">{t("checkin.underReview")}</Badge>
                    ) : p.checkedInAt ? (
                      <Badge tone="green">{t("checkin.in")}</Badge>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/** The search lists this many runners at most; more means type more. */
const MAX_MATCHES = 6;

/** One line of the runner's checklist: done, or something for the volunteer to act on. */
function CheckRow({
  label,
  detail,
  attention = false,
  t,
}: {
  label: string;
  detail?: string;
  attention?: boolean;
  t: Translate;
}) {
  return (
    <li className="flex items-center justify-between gap-4 border-b-2 border-line py-4">
      <span className="text-lg font-semibold">{label}</span>
      <span className="flex items-center gap-3">
        {detail ? (
          <span
            className={cn(
              "text-right text-sm",
              attention ? "font-bold text-neon-yellow" : "text-fg-dim",
            )}
          >
            {detail}
          </span>
        ) : null}
        <span
          role="img"
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center border-2 text-lg font-black",
            attention
              ? "border-neon-yellow text-neon-yellow"
              : "border-neon-lime text-neon-lime",
          )}
          aria-label={t(attention ? "checkin.attention" : "checkin.complete")}
        >
          {attention ? "!" : "✓"}
        </span>
      </span>
    </li>
  );
}
