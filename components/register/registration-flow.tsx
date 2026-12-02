"use client";

import { Link } from "@/components/i18n/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Eyebrow, FullPrice } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/field";
import { focusFirstInvalid, useFocusHeadingOnChange } from "@/components/ui/focus";
import { RadioGroup } from "@/components/ui/radio-group";
import { useToast } from "@/components/ui/toast";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import {
  PaymentFields,
  paymentsConfigured,
  type PaymentHandle,
} from "@/components/register/payment-fields";
import {
  AthMovilButtonPayment,
  AthMovilInstructions,
  AthMovilUnderReview,
  type AthMovilButtonHandle,
} from "@/components/register/ath-movil-payment";
import { PayPalPayment } from "@/components/register/paypal-payment";
import type { PayPalClientConfig } from "@/lib/paypal/config";
import {
  ChildrenFields,
  ageOn,
  emptyChild,
  validateChildren,
  type Child,
  type ChildErrors,
} from "@/components/register/children-fields";
import { buttonTakes, paymentCode } from "@/lib/ath-movil/config";
import { formatFinishTime, resultPace } from "@/lib/results/evidence";
import type { OwnFinish } from "@/lib/results/queries";
import type { Translate } from "@/lib/i18n/translate";
import type { Formatters } from "@/lib/i18n/format";
import {
  distanceLabel,
  startTimeLabel,
  waveLabel,
} from "@/lib/i18n/labels";
import { cn } from "@/lib/cn";
import {
  DONATIONS,
  FIXTURE_EXTRAS,
  MAX_CHILDREN,
  MAX_DONATION,
  MAX_SHIRTS,
  SERVICE_FEE,
  parseDonation,
  registrationTotal,
  shippingCharge,
  shirtCharge,
} from "@/lib/events/pricing";
import {
  completeRegistrationPaymentAction,
  startRegistrationPaymentAction,
  submitAthMovilPaymentAction,
  type AthMovilSubmission,
  type ConfirmedSignUp,
} from "@/lib/events/registrations";
import type { RaceCategory, RunningEvent, ShirtDesign } from "@/lib/types";

/**
 * Five-step registration: race → runner → extras → payment → confirmation.
 *
 * The whole flow is one client component holding its own state. For a race
 * published from /publish (`event.bookable`), leaving step 3 reserves the
 * spot and opens a Stripe payment for the amount the database computed;
 * step 4 collects it with Stripe's Payment Element, and the confirmation shows
 * the bib the database assigned once Stripe says it was paid. The runner
 * fields open pre-filled from their profile.
 *
 * Step 4 also offers ATH Móvil when the race has an account: the runner sends
 * the amount to it from the ATH Móvil app, types in the receipt's reference, and the
 * flow ends on a "payment under review" screen instead of the bib until an
 * admin approves it.
 *
 * A runner whose result the organizer has accepted has finished the race:
 * instead of the bib, they land on a finisher screen with their time.
 *
 * On a race that takes children, the first step also asks who is racing: the
 * adult, the adult with children, or only children. The children are typed in
 * on the runner step, below the adult, and are part of the same order and
 * payment. An adult who signs up only children picks no distance and no
 * shirt, photos or mail, and gets no bib of their own.
 *
 * For the fixture races nothing is persisted or charged: step 4 says so and
 * stands in for the round-trip with a timer, and the fields open with the
 * demo account.
 */
const STEPS = [
  { n: 1, key: "register.steps.race" },
  { n: 2, key: "register.steps.runner" },
  { n: 3, key: "register.steps.extras" },
  { n: 4, key: "register.steps.payment" },
  { n: 5, key: "register.steps.done" },
] as const;

const SHIRT_SIZES = ["XS", "S", "M", "L", "XL", "XXL"];

/** The demo account the fixture races open with. */
const DEMO_RUNNER: Runner = {
  firstName: "Alex",
  lastName: "Rivera",
  email: "alex.rivera@email.com",
  phone: "+1 787 555 0148",
  dob: "1994-03-18",
  gender: "male",
  emergencyName: "Marisol Rivera",
  emergencyPhone: "+1 787 555 0902",
  club: "Neons Nocturnos",
};

/** A registration already on file: what the confirmation screen shows. */
export type ConfirmedRegistration = {
  /** Null when the adult signed up only children. */
  categoryId: string | null;
  /** Null when the adult signed up only children. */
  bib: number | null;
  amount: number;
  email: string;
  name: string;
  /** The children on the sign-up, with their bibs. */
  children: { name: string; bib: number | null; categoryId: string }[];
};

/** Who an order is for, on a race that takes children. */
type Who = "self" | "both" | "children";

export type Runner = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dob: string;
  gender: string;
  emergencyName: string;
  emergencyPhone: string;
  club: string;
};

type Errors = Partial<Record<keyof Runner, string>>;

type PaymentMethod = "stripe" | "paypal" | "ath_movil";

/** The runner's unpaid sign-up as ATH Móvil left it; see `getAthMovilStatus`. */
export type AthMovilStatus =
  | { state: "submitted"; categoryId: string | null; submission: AthMovilSubmission }
  | { state: "rejected" }
  | null;

const EMPTY_ERRORS: Errors = {};
const NO_DESIGNS: ShirtDesign[] = [];

/** A shirt on the order: its size and, on a race that shows them, its design. */
type ShirtLine = { key: number; size: string; designId: string | null };

/**
 * The pattern `registrations` checks. Caught here so a short number is flagged
 * on this step rather than refused by the server after the payment step.
 */
const PHONE = /^\+?[0-9][0-9 ()-]{6,19}$/;

/** Messages come from the dictionary so validation speaks the reader's language. */
function validateRunner(r: Runner, t: Translate): Errors {
  const e: Errors = {};
  if (!r.firstName.trim()) e.firstName = t("register.errors.firstName");
  if (!r.lastName.trim()) e.lastName = t("register.errors.lastName");
  if (!r.email.trim()) e.email = t("register.errors.email");
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email))
    e.email = t("register.errors.emailInvalid");
  if (!r.phone.trim()) e.phone = t("register.errors.phone");
  else if (!PHONE.test(r.phone.trim()))
    e.phone = t("register.errors.phoneInvalid");
  if (!r.dob) e.dob = t("register.errors.dob");
  if (!r.emergencyName.trim())
    e.emergencyName = t("register.errors.emergencyName");
  if (!r.emergencyPhone.trim())
    e.emergencyPhone = t("register.errors.emergencyPhone");
  else if (!PHONE.test(r.emergencyPhone.trim()))
    e.emergencyPhone = t("register.errors.phoneInvalid");
  return e;
}

export function RegistrationFlow({
  event,
  initialRunner = DEMO_RUNNER,
  initialShirtSize = null,
  shirtDesigns = NO_DESIGNS,
  initialMailingAddress = "",
  existing = null,
  ownFinish = null,
  athMovil = null,
  paymentReturnFailed = false,
}: {
  event: RunningEvent;
  initialRunner?: Runner;
  /** The size saved on the runner's profile, preselected on each shirt if this race offers it. */
  initialShirtSize?: string | null;
  /** The shirts on offer; empty when the race sells its shirt by size alone. */
  shirtDesigns?: ShirtDesign[];
  /** The address saved in the runner's settings, filled in for the mail and for shirts. */
  initialMailingAddress?: string;
  /** Set when the runner has already signed up: opens on the confirmation. */
  existing?: ConfirmedRegistration | null;
  /** The runner's accepted finish: opens on the finisher screen instead. */
  ownFinish?: OwnFinish | null;
  /** Set when an ATH Móvil payment is waiting for review, or was rejected. */
  athMovil?: AthMovilStatus;
  /** Back from a payment page (a bank's, say) that did not go through. */
  paymentReturnFailed?: boolean;
}) {
  const { toast } = useToast();
  const t = useT();

  // Said once, on arrival: the page opens on the first step again, and
  // without this nothing tells the runner why.
  useEffect(() => {
    if (!paymentReturnFailed) return;
    toast({
      title: t("register.errors.paymentTitle"),
      body: t("register.errors.paymentIncomplete"),
      tone: "danger",
    });
    // `toast` and `t` are stable; this is about arriving, not about them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentReturnFailed]);
  const fmt = useFormat();
  const locale = useLocale();

  // A bookable race offers the extras and sizes its organizer picked,
  // possibly none.
  const shirtSizes = event.bookable ? (event.shirtSizes ?? []) : SHIRT_SIZES;
  const extras = event.bookable
    ? (event.extras ?? FIXTURE_EXTRAS)
    : FIXTURE_EXTRAS;
  const shirtPrice = shirtSizes.length > 0 ? extras.shirtPrice : null;
  // Shirts are always mailed: each one on the order pays this.
  const shirtShippingPrice = extras.shirtShippingPrice ?? 0;
  const photoPrice = extras.photoPrice;
  const shippingPrice = extras.shippingPrice;
  // What each child's medal adds to the mail; null unless the race mails them.
  const childShippingPrice = extras.childShippingPrice ?? null;
  // The medal rides in the same shipment, so the extra covers it too.
  const mailsMedals = Boolean(event.bookable && event.mailsMedals);
  const chargesSalesTax = Boolean(event.bookable && event.chargesSalesTax);
  const hasExtras =
    shirtPrice !== null ||
    photoPrice !== null ||
    extras.donationRecipient !== null ||
    shippingPrice !== null;

  const [confirmed, setConfirmed] = useState(existing);
  const [step, setStep] = useState(existing ? 5 : 1);
  const [review, setReview] = useState(
    athMovil?.state === "submitted" ? athMovil.submission : null,
  );
  const [categoryId, setCategoryId] = useState(
    existing?.categoryId ??
      (athMovil?.state === "submitted" ? athMovil.categoryId : undefined) ??
      event.categories.find((c) => c.name === event.featuredDistance)?.id ??
      event.categories[0].id,
  );
  // Children on the order: only on a race whose organizer allows them.
  const allowsChildren = Boolean(event.bookable && event.allowsChildren);
  const childPrice = event.childPrice ?? 0;
  const [who, setWho] = useState<Who>("self");
  const racing = who !== "children";
  const withChildren = allowsChildren && who !== "self";
  const [kids, setKids] = useState<Child[]>([]);
  const [kidErrors, setKidErrors] = useState<ChildErrors[]>([]);
  const nextKidKey = useRef(1);
  const [guardianWaiver, setGuardianWaiver] = useState(false);
  const [guardianWaiverError, setGuardianWaiverError] = useState(false);
  /** A blank child, in the first distance that still has room. */
  function newKid(): Child {
    const open = event.categories.find((c) => !c.full);
    return emptyChild(nextKidKey.current++, (open ?? event.categories[0]).id);
  }
  function chooseWho(next: Who) {
    setWho(next);
    // The children step opens with one card ready to fill in.
    if (next !== "self" && kids.length === 0) setKids([newKid()]);
  }
  function updateKid(key: number, field: keyof ChildErrors, value: string) {
    const at = kids.findIndex((k) => k.key === key);
    setKids((list) => list.map((k) => (k.key === key ? { ...k, [field]: value } : k)));
    // An edited field drops its error, as for the adult.
    setKidErrors((list) =>
      list.map((e, i) => {
        if (i !== at || !e[field]) return e;
        const rest = { ...e };
        delete rest[field];
        return rest;
      }),
    );
  }
  function removeKid(key: number) {
    const at = kids.findIndex((k) => k.key === key);
    setKids((list) => list.filter((k) => k.key !== key));
    setKidErrors((list) => list.filter((_, i) => i !== at));
  }
  const [waiver, setWaiver] = useState(false);
  const [waiverError, setWaiverError] = useState(false);
  const [runner, setRunner] = useState<Runner>(initialRunner);
  const [errors, setErrors] = useState<Errors>(EMPTY_ERRORS);

  /** An edited field drops its error; the rest stay until the next Continue. */
  function updateRunner(field: keyof Runner, value: string) {
    setRunner((r) => ({ ...r, [field]: value }));
    setErrors((e) => {
      if (!e[field]) return e;
      const rest = { ...e };
      delete rest[field];
      return rest;
    });
  }
  const [wantsShirt, setWantsShirt] = useState(false);
  // The shirts on the order, up to MAX_SHIRTS: each has its own size and, on
  // a race that shows its designs, its own design.
  const [shirtLines, setShirtLines] = useState<ShirtLine[]>([]);
  const nextShirtKey = useRef(1);
  /** The shirts still waiting for a design, by key. */
  const [designErrors, setDesignErrors] = useState<number[]>([]);
  /** A shirt as it is first shown: the runner's size, and a lone design picked. */
  function newShirt(): ShirtLine {
    return {
      key: nextShirtKey.current++,
      size:
        initialShirtSize && shirtSizes.includes(initialShirtSize)
          ? initialShirtSize
          : shirtSizes.includes("M")
            ? "M"
            : (shirtSizes[0] ?? "M"),
      // A lone design needs no picking; with several, the runner chooses
      // before moving on.
      designId: shirtDesigns.length === 1 ? shirtDesigns[0].id : null,
    };
  }
  function toggleShirt(on: boolean) {
    setWantsShirt(on);
    // The first shirt is there to fill in as soon as the box is ticked.
    if (on && shirtLines.length === 0) setShirtLines([newShirt()]);
  }
  function addShirt() {
    if (shirtLines.length < MAX_SHIRTS) setShirtLines([...shirtLines, newShirt()]);
  }
  function updateShirt(key: number, change: Partial<ShirtLine>) {
    setShirtLines((list) => list.map((s) => (s.key === key ? { ...s, ...change } : s)));
    if (change.designId) setDesignErrors((keys) => keys.filter((k) => k !== key));
  }
  function removeShirt(key: number) {
    setShirtLines((list) => list.filter((s) => s.key !== key));
    setDesignErrors((keys) => keys.filter((k) => k !== key));
  }
  const [wantsPhotos, setWantsPhotos] = useState(false);
  const [wantsMail, setWantsMail] = useState(false);
  const [mailingAddress, setMailingAddress] = useState(initialMailingAddress);
  const [addressError, setAddressError] = useState(false);
  const [presetDonation, setPresetDonation] = useState<number>(0);
  // What the runner typed in "Other amount"; while it holds anything it wins
  // over the preset buttons.
  const [customDonation, setCustomDonation] = useState("");
  const [donationError, setDonationError] = useState(false);
  const typedDonation = parseDonation(customDonation);
  const donation = customDonation.trim()
    ? (typedDonation ?? 0)
    : presetDonation;
  const [submitting, setSubmitting] = useState(false);
  /**
   * The held sign-up, once step 3 is behind us: the amount the database
   * priced it at, and the Stripe payment opened for it (null without Stripe).
   */
  const [payment, setPayment] = useState<{
    registrationId: string;
    clientSecret: string | null;
    amount: number;
    /** What PayPal's button loads with; null when PayPal is not on offer. */
    paypal: PayPalClientConfig | null;
  } | null>(null);
  const paymentRef = useRef<PaymentHandle>(null);
  const [chosenMethod, setChosenMethod] = useState<PaymentMethod>("stripe");
  const [reference, setReference] = useState("");
  const [referenceError, setReferenceError] = useState(false);
  const athButtonRef = useRef<AthMovilButtonHandle>(null);
  /** The runner chose, or was sent, to send the ATH Móvil payment by hand. */
  const [athByHand, setAthByHand] = useState(false);

  const stripeAvailable = Boolean(payment?.clientSecret) && paymentsConfigured();
  // The account the organizer picked for this race, if it takes ATH Móvil.
  const athAccount = event.bookable ? event.athMovil : undefined;
  const athAvailable = Boolean(athAccount);
  const paypalAvailable = Boolean(payment?.paypal);
  // The ways to pay this race offers, in the order they are listed.
  const offered = (
    [
      stripeAvailable && "stripe",
      paypalAvailable && "paypal",
      athAvailable && "ath_movil",
    ] as const
  ).filter((m): m is PaymentMethod => Boolean(m));
  // Whatever was picked, fall back to a method actually on offer.
  const method: PaymentMethod = offered.includes(chosenMethod)
    ? chosenMethod
    : (offered[0] ?? "stripe");
  const payingByAth = event.bookable && method === "ath_movil";
  // PayPal's own button is the call to action: its window only opens from a
  // click on it, so the flow's Complete button steps aside.
  const payingByPayPal = event.bookable && method === "paypal" && paypalAvailable;
  // With Payment Button keys on the account, ATH Móvil is asked for the money
  // in the runner's app; the hand-sent instructions are the fallback.
  const athPush =
    payingByAth &&
    Boolean(athAccount?.automatic) &&
    payment !== null &&
    buttonTakes(payment.amount) &&
    !athByHand;

  const category =
    event.categories.find((c) => c.id === categoryId) ?? event.categories[0];
  // At the event's cap every category is out of reach, whatever room each
  // has of its own.
  const soldOut = event.registrationStatus === "full";
  const categoryFull = (c: (typeof event.categories)[number]) =>
    soldOut || c.full;

  // The shirt and the photos are the runner's own: an adult who signs up only
  // children is offered neither, whatever was ticked before. The mail is too,
  // unless the race mails medals: then it carries the children's.
  const shirts = racing && wantsShirt && shirtPrice !== null ? shirtLines : [];
  const shirtCount = shirts.length;
  const shirtCost = shirtCharge(shirtCount, extras);
  const photos = racing && wantsPhotos;
  const kidCount = withChildren ? kids.length : 0;
  const mailsKidsMedals = childShippingPrice !== null && kidCount > 0;
  const canMail = shippingPrice !== null && (racing || mailsKidsMedals);
  const mail = canMail && wantsMail;
  // What the mail adds to this order, and what it would if it were ticked.
  const shipping = shippingCharge({ mail, racing, children: kidCount, extras });
  const mailOffer = shippingCharge({ mail: true, racing, children: kidCount, extras });
  // Shirts go by mail whether or not the mail extra is ticked.
  const needsAddress = mail || shirtCount > 0;

  const { tax, total } = useMemo(
    () =>
      registrationTotal({
        price: racing ? category.price : 0,
        extras,
        shirts: shirtCount,
        photos,
        donation,
        mail,
        salesTax: chargesSalesTax,
        children: kidCount,
        childPrice,
        racing,
      }),
    [
      racing,
      category.price,
      extras,
      shirtCount,
      photos,
      donation,
      mail,
      chargesSalesTax,
      kidCount,
      childPrice,
    ],
  );

  // On sale, the summary lists the usual prices and takes the sale off on a
  // line of its own; `category.price` and `childPrice` already have it off.
  const sale = event.sale;
  const categoryFullPrice = category.fullPrice ?? category.price;
  const childFullPrice = sale?.childFullPrice ?? childPrice;
  const saleDiscount =
    Math.round(
      ((racing ? categoryFullPrice - category.price : 0) +
        kidCount * (childFullPrice - childPrice)) *
        100,
    ) / 100;

  const done = step === 5;

  /** "+$22", or "Free" for an extra the organizer includes at no cost. */
  const extraPrice = (price: number) =>
    price === 0
      ? t("register.step3.free")
      : `+${Number.isInteger(price) ? fmt.moneyWhole(price) : fmt.money(price)}`;

  /** Where a mailed kit, a mailed medal, or the shirts go. */
  const addressField = (
    <Field
      label={t("register.step3.mailingAddress")}
      hint={t("register.step3.mailingAddressHint")}
      error={addressError ? t("register.step3.mailingAddressRequired") : undefined}
      className="mt-5"
    >
      {(p) => (
        <Textarea
          {...p}
          rows={3}
          maxLength={300}
          autoComplete="shipping street-address"
          value={mailingAddress}
          onChange={(e) => {
            setMailingAddress(e.target.value);
            if (e.target.value.trim()) setAddressError(false);
          }}
        />
      )}
    </Field>
  );

  /** A key under `register.errors`, or Stripe's own words about the card. */
  function fail(key: string | null, message?: string) {
    toast({
      title: t(
        key === null || key.startsWith("payment")
          ? "register.errors.paymentTitle"
          : "register.errors.saveTitle",
      ),
      body: key === null ? (message ?? "") : t(`register.errors.${key}`),
      tone: "danger",
    });
  }

  function finish(signUp: ConfirmedSignUp) {
    setConfirmed({ categoryId: racing ? category.id : null, ...signUp });
    setStep(5);
    toast({
      title: t("register.confirmToastTitle"),
      body: t("register.confirmToastBody", { event: event.name }),
    });
  }

  // On the payment step the figure that counts is what the server priced the
  // sign-up at — the amount the card is charged — not what this page worked
  // out from prices it loaded a while ago. They differ when the organizer
  // changed a price or the tax in between.
  const due = step === 4 && payment ? payment.amount : total;
  const priceChanged = due !== total;

  function goNext() {
    if (step === 1) {
      // The pre-selected distance may be one with no spots left. An adult
      // who is not racing picks none; the children's are checked on step 2.
      if (racing ? categoryFull(category) : soldOut) {
        toast({
          title: t("register.errors.saveTitle"),
          body: t(soldOut ? "register.step1.soldOut" : "register.errors.soldOut"),
          tone: "danger",
        });
        return;
      }
      if (!waiver) {
        setWaiverError(true);
        focusFirstInvalid();
        return;
      }
      setWaiverError(false);
    }
    if (step === 2) {
      const found = validateRunner(runner, t);
      // Whoever signs children up is an adult on race day.
      if (withChildren && runner.dob && !found.dob && ageOn(runner.dob, event.date) < 18) {
        found.dob = t("register.children.errors.guardianUnderage");
      }
      setErrors(found);
      const foundKids = withChildren
        ? validateChildren(
            kids,
            {
              raceDay: event.date,
              minimumAge: event.minimumAge,
              isFull: (id) => {
                const c = event.categories.find((x) => x.id === id);
                return !c || categoryFull(c);
              },
            },
            t,
          )
        : [];
      setKidErrors(foundKids);
      const needsGuardianWaiver = withChildren && !guardianWaiver;
      setGuardianWaiverError(needsGuardianWaiver);
      if (
        Object.keys(found).length > 0 ||
        foundKids.some((e) => Object.keys(e).length > 0)
      ) {
        toast({
          title: t("register.errors.toastTitle"),
          body: t("register.errors.toastBody"),
          tone: "danger",
        });
        focusFirstInvalid();
        return;
      }
      if (needsGuardianWaiver) {
        focusFirstInvalid();
        return;
      }
    }
    if (step === 3 && typedDonation === null) {
      setDonationError(true);
      focusFirstInvalid();
      return;
    }
    if (step === 3 && shirtDesigns.length > 0 && shirts.some((s) => !s.designId)) {
      setDesignErrors(shirts.filter((s) => !s.designId).map((s) => s.key));
      focusFirstInvalid();
      return;
    }
    if (step === 3 && needsAddress && !mailingAddress.trim()) {
      setAddressError(true);
      focusFirstInvalid();
      return;
    }
    if (step === 3 && event.bookable) {
      // Reserve the spot and open the payment for what the database prices
      // it at. Called again after going back: the same sign-up is updated.
      setSubmitting(true);
      startRegistrationPaymentAction({
        ...runner,
        categoryId: category.id,
        racing,
        children: withChildren
          ? kids.map(({ firstName, lastName, dob, gender, categoryId: distance }) => ({
              firstName,
              lastName,
              dob,
              gender,
              categoryId: distance,
            }))
          : [],
        guardianWaiverAccepted: withChildren && guardianWaiver,
        shirts: shirts.map(({ size, designId }) => ({ size, designId })),
        wantsPhotos: photos,
        donation,
        shipsByMail: mail,
        mailingAddress: needsAddress ? mailingAddress : "",
        waiverAccepted: waiver,
        locale,
      })
        .then((result) => {
          if (!result.ok) return fail(result.error);
          if ("confirmed" in result) return finish(result.confirmed);
          setPayment({
            registrationId: result.registrationId,
            clientSecret: result.clientSecret,
            amount: result.amount,
            paypal: result.paypal,
          });
          setStep(4);
        })
        .catch(() => fail("registrationFailed"))
        .finally(() => setSubmitting(false));
      return;
    }
    if (step === 4 && athPush) {
      const handle = athButtonRef.current;
      if (!handle) return;
      setSubmitting(true);
      handle
        .start()
        .catch(() => fail("registrationFailed"))
        .finally(() => setSubmitting(false));
      return;
    }
    if (step === 4 && payingByAth) {
      if (!payment) return;
      if (!reference.trim()) {
        setReferenceError(true);
        // Bring the field to the middle of the screen, clear of the sticky
        // header, and focus it so the message is read out where it applies.
        requestAnimationFrame(() => {
          const field = document.querySelector<HTMLElement>(
            '[name="ath-movil-reference"]',
          );
          field?.scrollIntoView({ behavior: "smooth", block: "center" });
          field?.focus({ preventScroll: true });
        });
        return;
      }
      setSubmitting(true);
      submitAthMovilPaymentAction(payment.registrationId, reference)
        .then((result) => {
          if (!result.ok) return fail(result.error);
          if ("confirmed" in result) return finish(result.confirmed);
          setReview(result.submitted);
          window.scrollTo({ top: 0 });
        })
        .catch(() => fail("registrationFailed"))
        .finally(() => setSubmitting(false));
      return;
    }
    if (step === 4 && payingByPayPal) {
      // The button is hidden then; nothing calls this. Kept for a keyboard
      // shortcut or a stale click: point at PayPal's button.
      document
        .querySelector<HTMLElement>("[data-paypal-payment]")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (step === 4 && event.bookable) {
      const handle = paymentRef.current;
      if (!payment || !handle) return;
      setSubmitting(true);
      handle
        .pay()
        .then(async (outcome) => {
          if (outcome.status === "failed") {
            fail(
              outcome.message
                ? null
                : outcome.unavailable
                  ? "paymentsUnavailable"
                  : "paymentIncomplete",
              outcome.message,
            );
            return;
          }
          const result = await completeRegistrationPaymentAction(
            payment.registrationId,
          );
          if (!result.ok) return fail(result.error);
          finish(result.confirmed);
        })
        .catch(() => fail("registrationFailed"))
        .finally(() => setSubmitting(false));
      return;
    }
    if (step === 4) {
      setSubmitting(true);
      // Stand-in for the payment round-trip.
      window.setTimeout(() => {
        setSubmitting(false);
        setStep(5);
        toast({
          title: t("register.confirmToastTitle"),
          body: t("register.confirmToastBody", { event: event.name }),
        });
      }, 900);
      return;
    }
    setStep((s) => Math.min(5, s + 1));
  }

  // Each step, and the screens that replace the flow, lead with their own
  // heading: take focus there so it isn't left on a button that's gone.
  useFocusHeadingOnChange(review && !done ? "review" : step);

  if (review && !done) {
    return <AthMovilUnderReview event={event} submission={review} />;
  }

  if (done && confirmed && ownFinish) {
    return (
      <Finished
        event={event}
        category={category}
        bib={confirmed.bib ?? 0}
        name={confirmed.name}
        finish={ownFinish}
        t={t}
        fmt={fmt}
      />
    );
  }

  if (done) {
    return (
      <Confirmation
        event={event}
        // An adult who signed up only children has no distance or bib.
        category={
          (confirmed ? confirmed.categoryId !== null : racing) ? category.name : null
        }
        total={confirmed?.amount ?? total}
        bib={confirmed ? confirmed.bib : 1048}
        kids={(confirmed?.children ?? []).map((c) => ({
          name: c.name,
          bib: c.bib,
          distance: event.categories.find((x) => x.id === c.categoryId)?.name ?? null,
        }))}
        email={confirmed?.email ?? runner.email}
        name={
          confirmed?.name ??
          `${runner.firstName.trim()} ${runner.lastName.trim()}`.trim()
        }
        t={t}
        fmt={fmt}
      />
    );
  }

  return (
    <div className="pb-28 lg:pb-0">
      {/* Flow header ---------------------------------------------------- */}
      <header className="sticky top-0 z-60 border-b-2 border-line bg-ink">
        <div className="mx-auto flex max-w-[1600px] items-center gap-4 px-4 py-3.5 sm:px-6 lg:px-10">
          <Link
            href={`/events/${event.slug}`}
            className="flex h-10 w-10 shrink-0 items-center justify-center border-2 border-line-strong text-fg-dim hover:border-fg-dim hover:text-fg"
            aria-label={t("register.backToEvent")}
          >
            ←
          </Link>
          <div className="min-w-0">
            <Eyebrow>
              {t("register.stepOf", {
                step,
                label: t(STEPS[step - 1].key),
              })}
            </Eyebrow>
            <p className="mt-0.5 truncate text-[15px] font-extrabold uppercase">
              {event.name}
            </p>
          </div>
        </div>

        {/* Mobile progress bars */}
        <div className="flex gap-1 px-4 pb-3 sm:px-6 lg:hidden">
          {STEPS.map((s) => (
            <span
              key={s.n}
              className={cn(
                "h-1.5 flex-1",
                step >= s.n ? "bg-neon-lime" : "bg-line",
              )}
            />
          ))}
        </div>
      </header>

      {/* Desktop step nav ------------------------------------------------ */}
      <nav
        aria-label={t("register.stepNav")}
        className="mx-auto hidden max-w-[1600px] grid-cols-5 border-b-2 border-line lg:grid"
      >
        {STEPS.map((s) => {
          const active = s.n === step;
          const past = s.n < step;
          return (
            <button
              key={s.n}
              type="button"
              onClick={() => s.n < step && setStep(s.n)}
              // Locked mid-request, like Back below: leaving the payment step
              // while the card is being confirmed unmounts the form under it.
              disabled={s.n > step || submitting}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex flex-col items-start gap-1.5 border-r-2 border-line px-6 py-5 text-left last:border-r-0",
                active
                  ? "bg-neon-lime text-ink"
                  : past
                    ? "text-fg hover:bg-carbon"
                    : "text-fg-faint",
              )}
            >
              <span className="font-mono text-[11px] tracking-[0.18em] opacity-75">
                0{s.n}
              </span>
              <span className="text-[15px] font-extrabold tracking-widest uppercase">
                {t(s.key)}
              </span>
            </button>
          );
        })}
      </nav>

      <div className="mx-auto grid max-w-[1600px] lg:grid-cols-[1fr_400px]">
        <div className="border-line px-4 py-8 sm:px-8 lg:min-h-168 lg:border-r-2 lg:px-10 lg:py-12">
          {step === 1 ? (
            <section>
              <h1 className="font-display text-3xl font-black uppercase sm:text-4xl">
                {t("register.step1.title")}
              </h1>
              <p className="mt-3 text-[15px] text-fg-dim">
                {t(racing ? "register.step1.body" : "register.step1.bodyChildren")}
              </p>
              {soldOut ? (
                <p
                  role="status"
                  className="mt-5 border-2 border-line px-4 py-3 text-[14px] font-semibold text-fg-muted"
                >
                  {t("register.step1.soldOut")}
                </p>
              ) : null}

              {allowsChildren ? (
                <RadioGroup
                  aria-label={t("register.step1.whoGroup")}
                  className="mt-8 grid gap-0.5 border-2 border-line bg-line sm:grid-cols-3"
                >
                  {(
                    [
                      {
                        value: "self",
                        label: t("register.step1.whoSelf"),
                        detail: t("register.step1.whoSelfDetail"),
                      },
                      {
                        value: "both",
                        label: t("register.step1.whoBoth"),
                        detail: t("register.step1.whoBothDetail", { max: MAX_CHILDREN }),
                      },
                      {
                        value: "children",
                        label: t("register.step1.whoChildren"),
                        detail: t("register.step1.whoChildrenDetail"),
                      },
                    ] as const
                  ).map(({ value, label, detail }) => {
                    const on = who === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => chooseWho(value)}
                        className={cn(
                          "flex items-start gap-4 px-5 py-5 text-left transition-colors",
                          on ? "bg-neon-lime/10 text-neon-lime" : "bg-ink hover:bg-carbon",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-1 h-5 w-5 shrink-0 border-2",
                            on ? "border-neon-lime bg-neon-lime" : "border-line-input",
                          )}
                        />
                        <span>
                          <span className="block font-display text-xl font-black uppercase">
                            {label}
                          </span>
                          <span className="mt-1 block text-[13px] text-fg-dim">
                            {detail}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </RadioGroup>
              ) : null}

              {racing ? (
              <RadioGroup
                aria-label={t("register.step1.categoryGroup")}
                className="mt-8 flex flex-col gap-0.5 border-2 border-line bg-line"
              >
                {event.categories.map((c) => {
                  const on = c.id === categoryId;
                  const full = categoryFull(c);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={full}
                      onClick={() => setCategoryId(c.id)}
                      className={cn(
                        "flex items-center justify-between gap-5 px-5 py-6 text-left transition-colors sm:px-7",
                        full
                          ? "cursor-not-allowed bg-ink opacity-40"
                          : on
                            ? "bg-neon-lime/10 text-neon-lime"
                            : "bg-ink hover:bg-carbon",
                      )}
                    >
                      <span className="flex items-center gap-4 sm:gap-5">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "h-5 w-5 shrink-0 border-2",
                            on
                              ? "border-neon-lime bg-neon-lime"
                              : "border-line-input",
                          )}
                        />
                        <span>
                          <span className="block font-display text-2xl font-black uppercase sm:text-3xl">
                            {distanceLabel(t, c.name)}
                          </span>
                          <span className="mt-1 block font-mono text-[11px] tracking-[0.14em] text-fg-dim uppercase">
                            {t("register.step1.categoryMeta", {
                              time: startTimeLabel(
                                t,
                                fmt,
                                c.startTime,
                                Boolean(event.endDate),
                              ),
                              wave: waveLabel(t, c.wave),
                              km: fmt.number(c.distanceKm),
                            })}
                          </span>
                        </span>
                      </span>
                      <span className="flex flex-col items-end font-display text-2xl font-black sm:text-3xl">
                        {fmt.price(c.price)}
                        {c.fullPrice !== undefined ? (
                          <FullPrice className="font-sans text-sm">
                            {fmt.price(c.fullPrice)}
                          </FullPrice>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </RadioGroup>
              ) : null}

              <div
                className={cn(
                  "mt-7 border-2 p-5",
                  waiverError ? "border-danger" : "border-line",
                )}
              >
                <Checkbox
                  checked={waiver}
                  aria-invalid={waiverError || undefined}
                  aria-describedby={waiverError ? "waiver-error" : undefined}
                  onChange={(e) => {
                    setWaiver(e.target.checked);
                    if (e.target.checked) setWaiverError(false);
                  }}
                  label={
                    <>
                      {t("register.step1.waiverPre")}{" "}
                      <Link
                        href="/legal/waiver"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-neon-lime underline underline-offset-2"
                      >
                        {t("register.step1.waiverLink")}
                      </Link>{" "}
                      {t("register.step1.waiverPost")}
                    </>
                  }
                />
                {waiverError ? (
                  <p
                    id="waiver-error"
                    role="alert"
                    className="mt-3 text-[13px] font-semibold text-danger"
                  >
                    {t("register.step1.waiverError")}
                  </p>
                ) : null}
              </div>
            </section>
          ) : null}

          {step === 2 ? (
            <section>
              <h1 className="font-display text-3xl font-black uppercase sm:text-4xl">
                {t(racing ? "register.step2.title" : "register.step2.titleGuardian")}
              </h1>
              <p className="mt-3 text-[15px] text-fg-dim">
                {t(racing ? "register.step2.body" : "register.step2.bodyGuardian")}
              </p>

              <div className="mt-8 grid gap-6 sm:grid-cols-2">
                <Field
                  label={t("register.step2.firstName")}
                  error={errors.firstName}
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={runner.firstName}
                      autoComplete="given-name"
                      onChange={(e) =>
                        updateRunner("firstName", e.target.value)
                      }
                    />
                  )}
                </Field>
                <Field
                  label={t("register.step2.lastName")}
                  error={errors.lastName}
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={runner.lastName}
                      autoComplete="family-name"
                      onChange={(e) => updateRunner("lastName", e.target.value)}
                    />
                  )}
                </Field>
                <Field label={t("register.step2.email")} error={errors.email}>
                  {(p) => (
                    <Input
                      {...p}
                      type="email"
                      inputMode="email"
                      value={runner.email}
                      autoComplete="email"
                      onChange={(e) => updateRunner("email", e.target.value)}
                    />
                  )}
                </Field>
                <Field label={t("register.step2.phone")} error={errors.phone}>
                  {(p) => (
                    <Input
                      {...p}
                      type="tel"
                      inputMode="tel"
                      value={runner.phone}
                      autoComplete="tel"
                      onChange={(e) => updateRunner("phone", e.target.value)}
                    />
                  )}
                </Field>
                <Field label={t("register.step2.dob")} error={errors.dob}>
                  {(p) => (
                    <Input
                      {...p}
                      type="date"
                      value={runner.dob}
                      autoComplete="bday"
                      onChange={(e) => updateRunner("dob", e.target.value)}
                    />
                  )}
                </Field>
                <Field label={t("register.step2.gender")}>
                  {(p) => (
                    <Select
                      {...p}
                      value={runner.gender}
                      onChange={(e) => updateRunner("gender", e.target.value)}
                    >
                      <option value="female">
                        {t("register.step2.genderFemale")}
                      </option>
                      <option value="male">
                        {t("register.step2.genderMale")}
                      </option>
                      <option value="other">
                        {t("register.step2.genderOther")}
                      </option>
                      <option value="undisclosed">
                        {t("register.step2.genderUndisclosed")}
                      </option>
                    </Select>
                  )}
                </Field>
              </div>

              <div className="mt-9 grid gap-6 border-t-2 border-line pt-8 sm:grid-cols-2">
                <Field
                  label={t("register.step2.emergencyName")}
                  error={errors.emergencyName}
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={runner.emergencyName}
                      onChange={(e) =>
                        updateRunner("emergencyName", e.target.value)
                      }
                    />
                  )}
                </Field>
                <Field
                  label={t("register.step2.emergencyPhone")}
                  error={errors.emergencyPhone}
                >
                  {(p) => (
                    <Input
                      {...p}
                      type="tel"
                      value={runner.emergencyPhone}
                      onChange={(e) =>
                        updateRunner("emergencyPhone", e.target.value)
                      }
                    />
                  )}
                </Field>
                <Field
                  label={t("register.step2.club")}
                  optional
                  className="sm:col-span-2"
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={runner.club}
                      onChange={(e) => updateRunner("club", e.target.value)}
                    />
                  )}
                </Field>
              </div>

              {withChildren ? (
                <ChildrenFields
                  list={kids}
                  errors={kidErrors}
                  categories={event.categories}
                  isFull={(id) => {
                    const c = event.categories.find((x) => x.id === id);
                    return !c || categoryFull(c);
                  }}
                  childPrice={childPrice}
                  minimumAge={event.minimumAge}
                  onChange={updateKid}
                  onAdd={() => setKids((list) => [...list, newKid()])}
                  onRemove={removeKid}
                  waiver={guardianWaiver}
                  waiverError={guardianWaiverError}
                  onWaiver={(accepted) => {
                    setGuardianWaiver(accepted);
                    if (accepted) setGuardianWaiverError(false);
                  }}
                />
              ) : null}
            </section>
          ) : null}

          {step === 3 ? (
            <section>
              <h1 className="font-display text-3xl font-black uppercase sm:text-4xl">
                {t("register.step3.title")}
              </h1>
              <p className="mt-3 text-[15px] text-fg-dim">
                {t("register.step3.body")}
              </p>
              {withChildren ? (
                <p
                  role="note"
                  className="mt-5 border-2 border-neon-yellow/60 p-5 text-[14px] leading-relaxed font-semibold text-fg"
                >
                  {t("register.children.notice")}
                </p>
              ) : null}

              <div className="mt-8 border-2 border-line">
                {/* An organizer may switch any extra off, or all of them. */}
                {!(racing ? hasExtras : extras.donationRecipient !== null || canMail) ? (
                  <p className="p-5 text-[15px] text-fg-dim sm:p-7">
                    {t("register.step3.none")}
                  </p>
                ) : null}
                {racing && shirtPrice !== null ? (
                  <div className="p-5 sm:p-7">
                    <div className="flex items-start justify-between gap-5">
                      <div>
                        <h2 className="font-display text-xl font-black uppercase">
                          {t("register.step3.shirt")}
                        </h2>
                        <p className="mt-1.5 text-sm text-fg-dim">
                          {t("register.step3.shirtDetail")}
                        </p>
                        <p className="mt-1.5 text-sm text-fg-dim">
                          {shirtShippingPrice > 0
                            ? t("register.step3.shirtShipping", {
                                price: fmt.money(shirtShippingPrice),
                              })
                            : t("register.step3.shirtShippingFree")}
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="font-display text-xl font-black text-neon-yellow">
                          {extraPrice(shirtPrice)}
                        </span>
                        <Checkbox
                          checked={wantsShirt}
                          onChange={(e) => toggleShirt(e.target.checked)}
                          label={
                            <span className="sr-only">
                              {t("register.step3.addShirt")}
                            </span>
                          }
                        />
                      </div>
                    </div>
                    {/* One block per shirt: its design, where the race shows them, and its size. */}
                    {shirts.map((line, i) => {
                      const n = i + 1;
                      const designError = designErrors.includes(line.key);
                      return (
                        <div
                          key={line.key}
                          role="group"
                          aria-labelledby={`shirt-${line.key}-title`}
                          className="mt-5 border-t-2 border-line pt-5"
                        >
                          <div className="flex items-center justify-between gap-4">
                            <h3
                              id={`shirt-${line.key}-title`}
                              className="font-mono text-[11px] tracking-[0.18em] text-neon-lime uppercase"
                            >
                              {t("register.step3.shirtN", { n })}
                            </h3>
                            {shirts.length > 1 ? (
                              <button
                                type="button"
                                onClick={() => removeShirt(line.key)}
                                aria-label={t("register.step3.removeShirt", { n })}
                                className="-my-2 min-h-11 px-2 text-xs font-bold tracking-wider text-fg-dim uppercase underline underline-offset-4 hover:text-fg"
                              >
                                {t("register.step3.removeShirtShort")}
                              </button>
                            ) : null}
                          </div>
                          {shirtDesigns.length > 0 ? (
                            <div className="mt-4">
                              <p
                                id={`shirt-${line.key}-design-label`}
                                className="font-mono text-[10px] tracking-[0.18em] text-fg-faint uppercase"
                              >
                                {t("register.step3.shirtDesign")}
                              </p>
                              <RadioGroup
                                aria-labelledby={`shirt-${line.key}-design-label`}
                                aria-describedby={
                                  designError ? `shirt-${line.key}-design-error` : undefined
                                }
                                aria-invalid={designError ? true : undefined}
                                className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3"
                              >
                                {shirtDesigns.map((d) => (
                                  <button
                                    key={d.id}
                                    type="button"
                                    role="radio"
                                    aria-checked={line.designId === d.id}
                                    onClick={() => updateShirt(line.key, { designId: d.id })}
                                    className={cn(
                                      "flex flex-col border-2 text-left",
                                      line.designId === d.id
                                        ? "border-neon-lime"
                                        : "border-line-strong hover:border-fg-dim",
                                    )}
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                      src={d.image}
                                      alt=""
                                      loading="lazy"
                                      className="aspect-square w-full bg-carbon object-contain"
                                    />
                                    <span
                                      className={cn(
                                        "px-3 py-2.5 text-[13px] font-bold break-words",
                                        line.designId === d.id
                                          ? "bg-neon-lime text-ink"
                                          : "text-fg-muted",
                                      )}
                                    >
                                      {d.name}
                                    </span>
                                  </button>
                                ))}
                              </RadioGroup>
                              {designError ? (
                                <p
                                  id={`shirt-${line.key}-design-error`}
                                  role="alert"
                                  tabIndex={-1}
                                  className="mt-3 flex items-center gap-2 text-[13px] font-semibold text-danger"
                                >
                                  <span aria-hidden="true">▲</span>
                                  {t("register.errors.shirtDesignRequired")}
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                          <RadioGroup
                            aria-label={t("register.step3.shirtSize")}
                            className="mt-4 flex flex-wrap gap-2"
                          >
                            {shirtSizes.map((s) => (
                              <button
                                key={s}
                                type="button"
                                role="radio"
                                aria-checked={line.size === s}
                                onClick={() => updateShirt(line.key, { size: s })}
                                className={cn(
                                  "min-w-14 border-2 px-3 py-3 text-[13px] font-bold",
                                  line.size === s
                                    ? "border-neon-lime bg-neon-lime text-ink"
                                    : "border-line-strong text-fg-muted hover:border-fg-dim",
                                )}
                              >
                                {s}
                              </button>
                            ))}
                          </RadioGroup>
                        </div>
                      );
                    })}
                    {shirtCount > 0 && shirtCount < MAX_SHIRTS ? (
                      <Button variant="outline" size="lg" className="mt-5" onClick={addShirt}>
                        {t("register.step3.addAnotherShirt")}
                      </Button>
                    ) : null}
                    {/* With the mail extra ticked, the address is asked for there. */}
                    {shirtCount > 0 && !mail ? addressField : null}
                  </div>
                ) : null}

                {racing && photoPrice !== null ? (
                  <div className="flex items-center justify-between gap-5 border-t-2 border-line p-5 first:border-t-0 sm:p-7">
                    <div>
                      <h2 className="font-display text-xl font-black uppercase">
                        {t("register.step3.photos")}
                      </h2>
                      <p className="mt-1.5 text-sm text-fg-dim">
                        {t("register.step3.photosDetail")}
                      </p>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="font-display text-xl font-black text-neon-yellow">
                        {extraPrice(photoPrice)}
                      </span>
                      <Checkbox
                        checked={wantsPhotos}
                        onChange={(e) => setWantsPhotos(e.target.checked)}
                        label={
                          <span className="sr-only">
                            {t("register.step3.addPhotos")}
                          </span>
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {extras.donationRecipient !== null ? (
                  <div className="border-t-2 border-line p-5 first:border-t-0 sm:p-7">
                    <h2 className="font-display text-xl font-black uppercase">
                      {t("register.step3.donate", {
                        recipient: extras.donationRecipient,
                      })}
                    </h2>
                    <p className="mt-1.5 text-sm text-fg-dim">
                      {t("register.step3.donateDetail")}
                    </p>
                    <RadioGroup
                      aria-label={t("register.step3.donationAmount")}
                      className="mt-5 flex flex-wrap gap-2"
                    >
                      {DONATIONS.map((d) => (
                        <button
                          key={d}
                          type="button"
                          role="radio"
                          aria-checked={
                            !customDonation.trim() && donation === d
                          }
                          onClick={() => {
                            setPresetDonation(d);
                            setCustomDonation("");
                            setDonationError(false);
                          }}
                          className={cn(
                            "min-w-16 border-2 px-4 py-3 text-sm font-bold",
                            !customDonation.trim() && donation === d
                              ? "border-neon-lime bg-neon-lime text-ink"
                              : "border-line-strong text-fg-muted hover:border-fg-dim",
                          )}
                        >
                          {fmt.moneyWhole(d)}
                        </button>
                      ))}
                    </RadioGroup>
                    <Field
                      label={t("register.step3.customDonation")}
                      error={
                        donationError
                          ? t("register.step3.customDonationInvalid", {
                              max: fmt.moneyWhole(MAX_DONATION),
                            })
                          : undefined
                      }
                      className="mt-5 max-w-56"
                    >
                      {(p) => (
                        <div className="relative">
                          <span
                            aria-hidden
                            className="pointer-events-none absolute inset-y-0 left-4 flex items-center text-fg-dim"
                          >
                            $
                          </span>
                          <Input
                            {...p}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="0.00"
                            value={customDonation}
                            onChange={(e) => {
                              setCustomDonation(e.target.value);
                              if (donationError)
                                setDonationError(
                                  parseDonation(e.target.value) === null,
                                );
                            }}
                            onBlur={() =>
                              setDonationError(typedDonation === null)
                            }
                            className="pl-8"
                          />
                        </div>
                      )}
                    </Field>
                  </div>
                ) : null}

                {canMail ? (
                  <div className="border-t-2 border-line p-5 first:border-t-0 sm:p-7">
                    <div className="flex items-start justify-between gap-5">
                      <div>
                        <h2 className="font-display text-xl font-black uppercase">
                          {t("register.step3.mail")}
                        </h2>
                        <p className="mt-1.5 text-sm text-fg-dim">
                          {t(
                            !racing
                              ? "register.step3.mailDetailChildren"
                              : mailsMedals
                                ? "register.step3.mailDetailWithMedal"
                                : "register.step3.mailDetail",
                          )}
                        </p>
                        {mailsKidsMedals && childShippingPrice !== null ? (
                          <p className="mt-1.5 text-sm text-fg-dim">
                            {t(
                              racing
                                ? "register.step3.mailChildren"
                                : "register.step3.mailChildrenGuardian",
                              { price: fmt.money(childShippingPrice) },
                            )}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="font-display text-xl font-black text-neon-yellow">
                          {extraPrice(mailOffer.base + mailOffer.children)}
                        </span>
                        <Checkbox
                          checked={wantsMail}
                          onChange={(e) => {
                            setWantsMail(e.target.checked);
                            setAddressError(false);
                          }}
                          label={
                            <span className="sr-only">
                              {t(
                                !racing
                                  ? "register.step3.addMailChildren"
                                  : mailsMedals
                                    ? "register.step3.addMailWithMedal"
                                    : "register.step3.addMail",
                              )}
                            </span>
                          }
                        />
                      </div>
                    </div>
                    {mail ? addressField : null}
                  </div>
                ) : null}

              </div>
            </section>
          ) : null}

          {step === 4 ? (
            <section>
              <h1 className="font-display text-3xl font-black uppercase sm:text-4xl">
                {t("register.step4.title")}
              </h1>
              <p className="mt-3 text-[15px] text-fg-dim">
                {t(
                  athPush
                    ? "register.athMovil.button.body"
                    : payingByAth
                      ? "register.athMovil.body"
                      : payingByPayPal
                        ? "register.paypal.body"
                        : "register.step4.body",
                )}
              </p>

              {athMovil?.state === "rejected" ? (
                <p
                  role="status"
                  className="mt-6 border-2 border-danger p-5 text-[15px] leading-relaxed text-fg sm:p-6"
                >
                  {t("register.athMovil.rejected")}
                </p>
              ) : null}

              {payment && offered.length > 1 ? (
                <RadioGroup
                  aria-label={t("register.paymentMethod.group")}
                  className={cn(
                    "mt-8 grid gap-0.5 border-2 border-line bg-line",
                    offered.length > 2 ? "sm:grid-cols-3" : "sm:grid-cols-2",
                  )}
                >
                  {(
                    [
                      {
                        value: "stripe",
                        label: t("register.paymentMethod.card"),
                        detail: t("register.paymentMethod.cardDetail"),
                      },
                      {
                        value: "paypal",
                        label: t("register.paymentMethod.paypal"),
                        detail: t("register.paymentMethod.paypalDetail"),
                      },
                      {
                        value: "ath_movil",
                        label: t("register.paymentMethod.athMovil"),
                        detail: t("register.paymentMethod.athMovilDetail"),
                      },
                    ] as const
                  )
                    .filter(({ value }) => offered.includes(value))
                    .map(({ value, label, detail }) => {
                    const on = method === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => setChosenMethod(value)}
                        className={cn(
                          "flex items-start gap-4 px-5 py-5 text-left transition-colors sm:px-6",
                          on
                            ? "bg-neon-lime/10 text-neon-lime"
                            : "bg-ink hover:bg-carbon",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-1 h-5 w-5 shrink-0 border-2",
                            on
                              ? "border-neon-lime bg-neon-lime"
                              : "border-line-input",
                          )}
                        />
                        <span>
                          <span className="block font-display text-xl font-black uppercase">
                            {label}
                          </span>
                          <span className="mt-1 block text-[13px] text-fg-dim">
                            {detail}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </RadioGroup>
              ) : null}

              {athPush && payment && athAccount ? (
                <div className="mt-8">
                  <AthMovilButtonPayment
                    // A repriced order starts afresh.
                    key={`${payment.registrationId}-${payment.amount}`}
                    ref={athButtonRef}
                    registrationId={payment.registrationId}
                    account={athAccount}
                    amount={payment.amount}
                    defaultPhone={runner.phone}
                    onConfirmed={finish}
                    onFallback={(error) => {
                      setAthByHand(true);
                      if (error) fail(error);
                    }}
                    onError={fail}
                  />
                </div>
              ) : payingByAth && payment && athAccount ? (
                <div className="mt-8">
                  {athAccount.automatic && buttonTakes(payment.amount) ? (
                    <p className="mb-4 text-[14px] text-fg-muted">
                      <button
                        type="button"
                        onClick={() => setAthByHand(false)}
                        className="font-semibold text-neon-lime underline underline-offset-4"
                      >
                        {t("register.athMovil.button.backToApp")}
                      </button>
                    </p>
                  ) : null}
                  <AthMovilInstructions
                    account={athAccount}
                    amount={payment.amount}
                    code={paymentCode(payment.registrationId)}
                    reference={reference}
                    onReferenceChange={(value) => {
                      setReference(value);
                      if (value.trim()) setReferenceError(false);
                    }}
                    error={
                      referenceError
                        ? t("register.athMovil.referenceRequired")
                        : undefined
                    }
                  />
                </div>
              ) : payingByPayPal && payment?.paypal ? (
                <div className="mt-8" data-paypal-payment>
                  <p className="mb-6 font-mono text-[11px] tracking-[0.14em] text-neon-lime uppercase">
                    {t("register.step4.hold")}
                  </p>
                  <PayPalPayment
                    // A repriced order starts afresh.
                    key={`${payment.registrationId}-${payment.amount}`}
                    registrationId={payment.registrationId}
                    amount={payment.amount}
                    config={payment.paypal}
                    onConfirmed={finish}
                    onError={fail}
                  />
                </div>
              ) : event.bookable && payment?.clientSecret && stripeAvailable ? (
                <>
                  <p className="mt-6 font-mono text-[11px] tracking-[0.14em] text-neon-lime uppercase">
                    {t("register.step4.hold")}
                  </p>
                  <div className="mt-8">
                    {/* A new secret means a repriced order: start afresh. */}
                    <PaymentFields
                      key={payment.clientSecret}
                      ref={paymentRef}
                      clientSecret={payment.clientSecret}
                      locale={locale}
                      returnUrl={
                        typeof window === "undefined"
                          ? ""
                          : `${window.location.origin}${window.location.pathname}`
                      }
                    />
                  </div>
                </>
              ) : (
                <p className="mt-8 border-2 border-line p-5 text-[15px] text-fg-dim sm:p-7">
                  {t(
                    event.bookable
                      ? "register.errors.paymentsUnavailable"
                      : "register.step4.demo",
                  )}
                </p>
              )}
            </section>
          ) : null}
        </div>

        {/* Order summary --------------------------------------------------- */}
        <aside className="border-t-2 border-line lg:border-t-0">
          <div className="lg:sticky lg:top-32">
            <div className="border-b-2 border-line px-5 py-7 sm:px-7">
              <Eyebrow>{t("register.summary.title")}</Eyebrow>
              <dl className="mt-5">
                {racing ? (
                  <SummaryRow
                    label={t("register.summary.registration", {
                      category: distanceLabel(t, category.name),
                    })}
                    value={fmt.money(categoryFullPrice)}
                  />
                ) : null}
                {withChildren
                  ? kids.map((k, i) => {
                      const distance = event.categories.find(
                        (c) => c.id === k.categoryId,
                      );
                      return (
                        <SummaryRow
                          key={k.key}
                          label={t("register.summary.child", {
                            name:
                              k.firstName.trim() ||
                              t("register.children.child", { n: i + 1 }),
                            category: distance ? distanceLabel(t, distance.name) : "",
                          })}
                          value={
                            childFullPrice === 0
                              ? t("register.step3.free")
                              : fmt.money(childFullPrice)
                          }
                        />
                      );
                    })
                  : null}
                {sale && saleDiscount > 0 ? (
                  <SummaryRow
                    label={t("register.summary.sale", { percent: sale.percent })}
                    value={`−${fmt.money(saleDiscount)}`}
                  />
                ) : null}
                {shirts.map((line) => {
                  const design = shirtDesigns.find((d) => d.id === line.designId);
                  return (
                    <SummaryRow
                      key={line.key}
                      label={
                        design
                          ? t("register.summary.shirtDesign", {
                              design: design.name,
                              size: line.size,
                            })
                          : t("register.summary.shirt", { size: line.size })
                      }
                      value={fmt.money(shirtPrice ?? 0)}
                    />
                  );
                })}
                {photos ? (
                  <SummaryRow
                    label={t("register.summary.photos")}
                    value={fmt.money(photoPrice ?? 0)}
                  />
                ) : null}
                {donation > 0 ? (
                  <SummaryRow
                    label={t("register.summary.donation")}
                    value={fmt.money(donation)}
                  />
                ) : null}
                <SummaryRow
                  label={t("register.summary.serviceFee")}
                  value={fmt.money(SERVICE_FEE)}
                  muted
                />
                {mail ? (
                  <SummaryRow
                    label={t("register.summary.shipping")}
                    value={fmt.money(shipping.base)}
                  />
                ) : null}
                {shipping.children > 0 ? (
                  <SummaryRow
                    label={t("register.summary.childShipping")}
                    value={fmt.money(shipping.children)}
                  />
                ) : null}
                {shirtCost.shipping > 0 ? (
                  <SummaryRow
                    label={t("register.summary.shirtShipping", { count: shirtCount })}
                    value={fmt.money(shirtCost.shipping)}
                  />
                ) : null}
                {chargesSalesTax ? (
                  <SummaryRow
                    label={t("register.summary.salesTax")}
                    value={fmt.money(tax)}
                    muted
                  />
                ) : null}
              </dl>
              <div className="mt-6 flex items-baseline justify-between">
                <span className="text-[15px] font-extrabold tracking-[0.12em] uppercase">
                  {t("register.summary.total")}
                </span>
                <span className="font-display text-4xl font-black tracking-[-0.03em] text-neon-yellow tabular-nums">
                  {fmt.money(due)}
                </span>
              </div>
              {priceChanged ? (
                <p
                  role="status"
                  className="mt-3 text-[13px] leading-relaxed font-semibold text-neon-yellow"
                >
                  {t("register.summary.priceChanged", { total: fmt.money(due) })}
                </p>
              ) : null}
            </div>

            <div className="hidden px-5 py-7 sm:px-7 lg:block">
              {step === 4 && payingByPayPal ? (
                <p className="border-2 border-line p-4 text-[14px] leading-relaxed text-fg-dim">
                  {t("register.paypal.useButton")}
                </p>
              ) : (
              <Button
                block
                size="xl"
                onClick={goNext}
                disabled={submitting}
                aria-busy={submitting}
              >
                {submitting
                  ? t("register.summary.processing")
                  : step === 4
                    ? athPush
                      ? t("register.athMovil.button.submit")
                      : payingByAth
                        ? t("register.athMovil.submit")
                        : t("register.summary.complete")
                    : t("register.summary.continue")}
              </Button>
              )}
              {step > 1 ? (
                <Button
                  block
                  variant="outline"
                  size="lg"
                  className="mt-3"
                  // Going back mid-request would be undone when it returns.
                  disabled={submitting}
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                >
                  {t("register.summary.back")}
                </Button>
              ) : null}
              <p className="mt-5 text-xs leading-relaxed text-fg-faint">
                {t("register.summary.refundPre")}{" "}
                <Link
                  href="/legal/refunds"
                  className="text-neon-lime underline"
                >
                  {t("register.summary.refundLink")}
                </Link>
                .
              </p>
            </div>

            <div className="border-t-2 border-line bg-carbon px-5 py-6 sm:px-7">
              <Eyebrow>{t("register.summary.raceDay")}</Eyebrow>
              <p className="mt-3 text-[15px] leading-relaxed text-fg-muted">
                {fmt.eventDates(event.date, event.endDate)}
                <br />
                {startTimeLabel(
                  t,
                  fmt,
                  category.startTime,
                  Boolean(event.endDate),
                )}{" "}
                · {event.venue}
              </p>
            </div>
          </div>
        </aside>
      </div>

      {/* Sticky mobile action bar --------------------------------------- */}
      <div className="fixed inset-x-0 bottom-0 z-60 grid grid-cols-[auto_1fr] items-center border-t-2 border-line bg-ink pb-[env(safe-area-inset-bottom)] lg:hidden">
        <div className="px-4 py-2">
          <Eyebrow className="text-[9px]">
            {t("register.summary.total")}
          </Eyebrow>
          <p className="font-display text-xl font-black text-neon-yellow tabular-nums">
            {fmt.money(due)}
          </p>
        </div>
        <div className="flex">
          {step > 1 ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="min-h-14 border-l-2 border-line px-5 text-xs font-bold tracking-wider text-fg-dim uppercase disabled:opacity-40"
            >
              {t("register.summary.back")}
            </button>
          ) : null}
          {step === 4 && payingByPayPal ? (
            <p className="flex min-h-14 flex-1 items-center border-l-2 border-line px-4 text-xs leading-snug text-fg-dim">
              {t("register.paypal.useButtonShort")}
            </p>
          ) : (
          <Button
            size="lg"
            onClick={goNext}
            disabled={submitting}
            aria-busy={submitting}
            className="min-h-14 flex-1 rounded-none"
          >
            {submitting
              ? t("register.summary.processing")
              : step === 4
                ? athPush
                  ? t("register.athMovil.button.submitShort")
                  : payingByAth
                    ? t("register.athMovil.submitShort")
                    : t("register.summary.completeShort")
                : t("register.summary.continue")}
          </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  muted,
}: {
  label: string;
  value: string;
  muted?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex justify-between border-b-2 border-line py-3.5 text-[15px]",
        muted && "text-fg-dim",
      )}
    >
      <dt>{label}</dt>
      <dd className={muted ? "" : "font-bold"}>{value}</dd>
    </div>
  );
}

/* -------------------------------------------------------------------- */
/* Confirmation                                                         */
/* -------------------------------------------------------------------- */

function Confirmation({
  event,
  category,
  total,
  bib,
  kids,
  email,
  name,
  t,
  fmt,
}: {
  event: RunningEvent;
  /** The adult's distance; null when they signed up only children. */
  category: string | null;
  total: number;
  /** The adult's bib; null when they signed up only children. */
  bib: number | null;
  /** The children on the order, with their bibs and distances. */
  kids: { name: string; bib: number | null; distance: string | null }[];
  email: string;
  name: string;
  t: Translate;
  fmt: Formatters;
}) {
  const categoryName = category ? distanceLabel(t, category) : "";
  return (
    <div className="grid lg:grid-cols-[1fr_460px]">
      <section className="relative overflow-hidden border-line px-4 py-14 sm:px-8 lg:border-r-2 lg:px-12 lg:py-24">
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[linear-gradient(135deg,#050505_0%,#0d1f00_60%,#2a5c00_130%)]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[repeating-linear-gradient(45deg,rgba(255,255,255,0.05)_0_12px,transparent_12px_24px)]"
        />
        <div className="relative">
          <div
            aria-hidden="true"
            className="animate-pop-in flex h-20 w-20 items-center justify-center bg-neon-yellow text-4xl"
          >
            🏁
          </div>
          <h1 className="animate-rise-in mt-7 font-display text-6xl leading-[0.85] font-black tracking-[-0.04em] uppercase sm:text-7xl lg:text-8xl">
            {t("register.confirmation.titleLine1")}
            <br />
            <span className="text-neon-lime">
              {t("register.confirmation.titleLine2")}
            </span>
          </h1>
          <p className="mt-6 font-display text-2xl font-extrabold uppercase">
            {event.name}
          </p>
          <p className="mt-1.5 font-mono text-[13px] tracking-[0.14em] text-fg-muted uppercase">
            {fmt.longDate(event.date)} ·{" "}
            {startTimeLabel(t, fmt, event.startTime, Boolean(event.endDate))}
          </p>

          <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button href={`/events/${event.slug}`} size="lg">
              {t("register.confirmation.viewEvent")}
            </Button>
          </div>
        </div>
      </section>

      <aside className="px-4 py-10 sm:px-8 lg:px-10">
        <div className="border-2 border-line bg-carbon">
          <div className="flex items-center justify-between border-b-2 border-line px-5 py-4">
            <span className="font-mono text-[11px] tracking-[0.18em] text-neon-lime uppercase">
              {t("register.confirmation.racePass")}
            </span>
            {category ? (
              <span className="font-mono text-[11px] tracking-[0.18em] text-fg-faint">
                NR-{event.date.slice(0, 4)}-{category.replace(/\s/g, "").toUpperCase()}
              </span>
            ) : null}
          </div>

          {category && bib !== null ? (
            <div className="px-5 py-8 text-center">
              <Eyebrow className="tracking-[0.2em]">
                {t("register.confirmation.bibNumber")}
              </Eyebrow>
              <p className="mt-2 font-display text-7xl leading-none font-black tracking-[-0.04em] tabular-nums sm:text-8xl">
                {bib}
              </p>
              <p className="mt-3 font-mono text-[12px] tracking-[0.16em] text-neon-yellow uppercase">
                {t("register.confirmation.bibMeta", {
                  name,
                  category: categoryName,
                })}
              </p>
            </div>
          ) : null}

          {kids.length > 0 ? (
            <div
              className={cn(
                "px-5 py-6",
                category && bib !== null && "border-t-2 border-line",
              )}
            >
              <Eyebrow className="tracking-[0.2em]">
                {t("register.confirmation.children")}
              </Eyebrow>
              <ul className="mt-3">
                {kids.map((k, i) => (
                  <li
                    key={i}
                    className="flex items-baseline justify-between gap-4 border-b-2 border-line py-3 last:border-b-0"
                  >
                    <span className="min-w-0">
                      <span className="block font-bold wrap-break-word">{k.name}</span>
                      {k.distance ? (
                        <span className="mt-0.5 block font-mono text-[11px] tracking-[0.14em] text-fg-dim uppercase">
                          {distanceLabel(t, k.distance)}
                        </span>
                      ) : null}
                    </span>
                    {k.bib !== null ? (
                      <span className="font-display text-3xl leading-none font-black tabular-nums">
                        <span className="sr-only">
                          {t("register.confirmation.bibNumber")}{" "}
                        </span>
                        {k.bib}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="mt-5 border-2 border-line px-5 py-5">
          <Eyebrow>{t("register.confirmation.receiptSentTo")}</Eyebrow>
          <p className="mt-2 text-[15px]">{email}</p>
          <p className="mt-3 flex items-center justify-between text-[13px] text-fg-dim">
            {/* A bookable race only reaches this screen once Stripe has it. */}
            <span>{t("register.confirmation.totalCharged")}</span>
            <span className="font-bold text-fg">{fmt.money(total)}</span>
          </p>
        </div>

        <div className="mt-5 flex items-center gap-3">
          <Badge tone="green">
            {t("register.confirmation.registrationConfirmed")}
          </Badge>
          <Badge tone="green">
            {t("register.confirmation.paymentReceived")}
          </Badge>
        </div>
      </aside>
    </div>
  );
}

/* -------------------------------------------------------------------- */
/* Finished                                                             */
/* -------------------------------------------------------------------- */

/** Stand-in for a race whose organizer has not added the medal yet. */
const MEDAL_PLACEHOLDER = "/medals/placeholder.svg";

/**
 * The race is behind them: the confirmation's layout, with the finish time
 * and the medal where the bib and the receipt were.
 */
function Finished({
  event,
  category,
  bib,
  name,
  finish: { finishSeconds, distanceRunKm },
  t,
  fmt,
}: {
  event: RunningEvent;
  category: RaceCategory;
  bib: number;
  name: string;
  finish: OwnFinish;
  t: Translate;
  fmt: Formatters;
}) {
  const categoryName = distanceLabel(t, category.name);
  return (
    <div className="grid lg:grid-cols-[1fr_460px]">
      <section className="relative overflow-hidden border-line px-4 py-14 sm:px-8 lg:border-r-2 lg:px-12 lg:py-24">
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[linear-gradient(135deg,#050505_0%,#1f1d00_60%,#5c5200_130%)]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[repeating-linear-gradient(45deg,rgba(255,255,255,0.05)_0_12px,transparent_12px_24px)]"
        />
        <div className="relative">
          <div
            aria-hidden="true"
            className="animate-pop-in flex h-20 w-20 items-center justify-center bg-neon-lime text-4xl"
          >
            🏅
          </div>
          <h1 className="animate-rise-in mt-7 font-display text-6xl leading-[0.85] font-black tracking-[-0.04em] uppercase sm:text-7xl lg:text-8xl">
            {t("register.finished.titleLine1")}
            <br />
            <span className="text-neon-yellow">
              {t("register.finished.titleLine2")}
            </span>
          </h1>
          <p className="mt-6 font-display text-2xl font-extrabold uppercase">
            {event.name}
          </p>
          <p className="mt-1.5 font-mono text-[13px] tracking-[0.14em] text-fg-muted uppercase">
            {fmt.longDate(event.date)}
          </p>

          <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <Button href="/runners/me" size="lg">
              {t("register.finished.raceHistory")}
            </Button>
            <Button href={`/events/${event.slug}`} size="lg" variant="outline">
              {t("register.confirmation.viewEvent")}
            </Button>
          </div>
        </div>
      </section>

      <aside className="px-4 py-10 sm:px-8 lg:px-10">
        <div className="border-2 border-line bg-carbon">
          <div className="flex items-center justify-between border-b-2 border-line px-5 py-4">
            <span className="font-mono text-[11px] tracking-[0.18em] text-neon-yellow uppercase">
              {t("register.finished.officialTime")}
            </span>
            <span className="font-mono text-[11px] tracking-[0.18em] text-fg-faint">
              #{bib}
            </span>
          </div>

          <div className="px-5 py-8 text-center">
            <p className="font-display text-7xl leading-none font-black tracking-[-0.04em] tabular-nums sm:text-8xl">
              {formatFinishTime(finishSeconds)}
            </p>
            <p className="mt-3 font-mono text-[12px] tracking-[0.16em] text-neon-lime uppercase">
              {t("register.confirmation.bibMeta", {
                name,
                category: categoryName,
              })}
            </p>
          </div>

          <dl className="grid grid-cols-2 border-t-2 border-line">
            <div className="border-r-2 border-line px-5 py-4">
              <dt>
                <Eyebrow>{t("register.finished.pace")}</Eyebrow>
              </dt>
              <dd className="mt-1.5 font-bold tabular-nums">
                {resultPace(finishSeconds, category.distanceKm, distanceRunKm)}
              </dd>
            </div>
            <div className="px-5 py-4">
              <dt>
                <Eyebrow>{t("register.finished.distance")}</Eyebrow>
              </dt>
              <dd className="mt-1.5 font-bold tabular-nums">
                {fmt.distance(distanceRunKm ?? category.distanceKm)}
              </dd>
            </div>
          </dl>
        </div>

        <figure className="mt-5 flex items-center gap-5 border-2 border-line px-5 py-5">
          {/* A Supabase Storage URL, like the cover; see `EventCover`. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={event.medalImage ?? MEDAL_PLACEHOLDER}
            alt={
              event.medalImage
                ? t("events.tabs.medalAlt", { name: event.name })
                : t("events.tabs.medalPlaceholderAlt")
            }
            decoding="async"
            className="aspect-square w-24 shrink-0 bg-carbon object-contain p-2"
          />
          <figcaption>
            <Eyebrow>{t("register.finished.medalEarned")}</Eyebrow>
            <p className="mt-2 text-[13px] leading-relaxed text-fg-dim">
              {t("register.finished.medalBody")}
            </p>
          </figcaption>
        </figure>

        <div className="mt-5 flex items-center gap-3">
          <Badge tone="green">{t("register.finished.resultAccepted")}</Badge>
        </div>
      </aside>
    </div>
  );
}
