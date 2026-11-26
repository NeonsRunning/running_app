import "server-only";
import { hasSupabaseEnv } from "@/lib/supabase/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { paymentCode, toAthMovilAccount, type AthMovilAccount } from "./config";

export type AthMovilSubmissionRow = {
  id: string;
  code: string;
  eventName: string;
  eventDate: string;
  runnerName: string;
  email: string;
  phone: string;
  amount: number;
  reference: string;
  submittedAt: string;
  /** The business account it was sent to; null for older submissions. */
  account: { label: string; path: string } | null;
};

/**
 * ATH Móvil submissions waiting for review, oldest first. Empty for anyone
 * but a platform admin: `ath_movil_review_queue()` checks the role.
 */
export async function listAthMovilSubmissions(): Promise<AthMovilSubmissionRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ath_movil_review_queue");
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    code: paymentCode(r.id),
    eventName: r.event_name,
    eventDate: r.event_date,
    runnerName: `${r.first_name} ${r.last_name}`,
    email: r.email,
    phone: r.phone,
    amount: Number(r.amount),
    reference: r.payment_reference,
    submittedAt: r.payment_submitted_at,
    account:
      r.account_label && r.account_path
        ? { label: r.account_label, path: r.account_path }
        : null,
  }));
}

export type EventPaymentRow = {
  id: string;
  code: string;
  runnerName: string;
  email: string;
  phone: string;
  /** Null when the adult signed up only children. */
  categoryId: string | null;
  amount: number;
  reference: string;
  submittedAt: string;
  /** Business path it was sent to; empty for older submissions. */
  accountPath: string;
  /**
   * Whether the viewer may approve or reject it: a platform admin, or the
   * organizer when the money went into an account they own. Mirrors
   * `can_review_ath_movil_payment()`, which decides.
   */
  canReview: boolean;
};

/**
 * One event's ATH Móvil submissions waiting for review, oldest first. Read
 * through RLS, so it is empty for anyone but the event's organizer and
 * platform admins.
 */
export async function listEventAthMovilSubmissions(
  eventId: string,
): Promise<EventPaymentRow[]> {
  const supabase = await createClient();
  const [{ data, error }, { data: auth }, { data: isAdmin }] = await Promise.all([
    supabase
      .from("registrations")
      .select(
        "id, first_name, last_name, email, phone, category_id, amount, payment_reference, payment_submitted_at, account:ath_movil_accounts!registrations_ath_movil_account_id_fkey (path, owner_id)",
      )
      .eq("event_id", eventId)
      .eq("status", "pending")
      .not("payment_submitted_at", "is", null)
      .order("payment_submitted_at"),
    supabase.auth.getUser(),
    supabase.rpc("is_platform_admin"),
  ]);
  if (error || !data) return [];
  const viewer = auth.user?.id;

  return data.map((r) => ({
    id: r.id,
    code: paymentCode(r.id),
    runnerName: `${r.first_name} ${r.last_name}`,
    email: r.email,
    phone: r.phone,
    categoryId: r.category_id,
    amount: Number(r.amount),
    // Both set together by `submit_ath_movil_payment()`.
    reference: r.payment_reference ?? "",
    submittedAt: r.payment_submitted_at ?? "",
    accountPath: r.account?.path ?? "",
    canReview:
      isAdmin === true ||
      (Boolean(viewer) && r.account?.owner_id === viewer),
  }));
}

/** The organizer who holds an account's business app, as the admin sees them. */
export type AthMovilOwner = { id: string; handle: string; name: string };

export type AthMovilAccountRow = AthMovilAccount & {
  qrPath: string | null;
  active: boolean;
  /**
   * The organizer who holds the business app and may approve payments into
   * it; null when only platform admins review. Stored by account id — a
   * handle is the runner's to change — and filled in only for the admin page
   * (`withOwners`).
   */
  owner: AthMovilOwner | null;
  /**
   * The last characters of the Payment Button public token, so the admin can
   * tell which keys are on file; null without keys, and on every page but the
   * admin's (`withKeys`). The keys themselves never leave the server.
   */
  keyHint: string | null;
};

/** "…c4f2": enough of a public token to recognise it by. */
export function keyHint(publicToken: string): string {
  return `…${publicToken.slice(-4)}`;
}

/** The accounts' key hints, by account id. Service role: admins only. */
export async function getKeyHints(accountIds: string[]): Promise<Map<string, string>> {
  if (!accountIds.length) return new Map();
  const { data } = await createAdminClient()
    .from("ath_movil_account_keys")
    .select("account_id, public_token")
    .in("account_id", accountIds);
  return new Map((data ?? []).map((k) => [k.account_id, keyHint(k.public_token)]));
}

/**
 * These accounts' owners, by id. Read with the service role: an owner's
 * profile may be private, and only admins ever see this — callers must have
 * checked that first.
 */
export async function getOwners(
  ownerIds: (string | null)[],
): Promise<Map<string, AthMovilOwner>> {
  const ids = [...new Set(ownerIds.filter((id): id is string => Boolean(id)))];
  if (!ids.length) return new Map();
  const { data } = await createAdminClient()
    .from("profiles")
    .select("id, handle, full_name")
    .in("id", ids);
  return new Map(
    (data ?? []).map((p) => [p.id, { id: p.id, handle: p.handle, name: p.full_name }]),
  );
}

/**
 * The ATH Móvil Business accounts admins have listed, by label. Retired ones
 * are left out unless asked for, and owners and key hints are only looked
 * up when asked for: all are for the admin page alone, which has checked the
 * role.
 */
export async function listAthMovilAccounts({
  includeRetired = false,
  withOwners = false,
  withKeys = false,
}: {
  includeRetired?: boolean;
  withOwners?: boolean;
  withKeys?: boolean;
} = {}): Promise<AthMovilAccountRow[]> {
  if (!hasSupabaseEnv()) return [];

  const supabase = await createClient();
  let query = supabase
    .from("ath_movil_accounts")
    .select("id, label, path, qr_path, active, owner_id, button_enabled");
  if (!includeRetired) query = query.eq("active", true);
  const { data, error } = await query.order("label");
  if (error || !data) return [];

  const owners = withOwners
    ? await getOwners(data.map((r) => r.owner_id))
    : new Map<string, AthMovilOwner>();
  const hints = withKeys
    ? await getKeyHints(data.filter((r) => r.button_enabled).map((r) => r.id))
    : new Map<string, string>();

  return data.map((r) => ({
    ...toAthMovilAccount(r),
    qrPath: r.qr_path,
    active: r.active,
    owner: r.owner_id ? (owners.get(r.owner_id) ?? null) : null,
    keyHint: hints.get(r.id) ?? null,
  }));
}
