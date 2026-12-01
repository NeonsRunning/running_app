"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { useT } from "@/components/i18n/provider";
import {
  removeAthMovilKeysAction,
  saveAthMovilKeysAction,
  type KeysResult,
} from "@/lib/ath-movil/accounts";
import type { AthMovilAccountRow } from "@/lib/ath-movil/queries";

/**
 * An account's Payment Button keys: whether runners paying into it are asked
 * for the money in their app (see `lib/ath-movil/button/payments.ts`). The
 * keys go to the server and never come back; only the end of the public
 * token is shown, to tell which pair is on file.
 */
export function AthMovilKeys({
  account,
  onChange,
}: {
  account: AthMovilAccountRow;
  onChange: (account: AthMovilAccountRow) => void;
}) {
  const t = useT();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    publicToken?: string;
    privateToken?: string;
  }>({});
  const [error, setError] = useState<string>();
  const on = account.automatic;

  function done(result: KeysResult, saved: boolean) {
    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      setError(result.error);
      return;
    }
    onChange(result.account);
    setOpen(false);
    setFieldErrors({});
    setError(undefined);
    if (saved && result.webhook === "failed") {
      toast({
        title: t("adminAccounts.keys.webhookFailedTitle"),
        body: t("adminAccounts.keys.webhookFailedBody"),
        tone: "danger",
      });
    } else {
      toast({
        title: t(saved ? "adminAccounts.keys.savedTitle" : "adminAccounts.keys.removedTitle"),
        body: t(saved ? "adminAccounts.keys.savedBody" : "adminAccounts.keys.removedBody", {
          label: account.label,
        }),
      });
    }
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    const result = await saveAthMovilKeysAction(
      account.id,
      String(data.get("publicToken") ?? ""),
      String(data.get("privateToken") ?? ""),
    ).catch((): KeysResult => ({ ok: false, error: "saveFailed" }));
    setBusy(false);
    done(result, true);
  }

  async function remove() {
    if (!window.confirm(t("adminAccounts.keys.removeConfirm", { label: account.label }))) return;
    setBusy(true);
    const result = await removeAthMovilKeysAction(account.id).catch(
      (): KeysResult => ({ ok: false, error: "saveFailed" }),
    );
    setBusy(false);
    done(result, false);
  }

  const err = (key?: string) => (key ? t(`adminAccounts.errors.${key}`) : undefined);

  return (
    <div className="basis-full border-t-2 border-line pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={on ? "lime" : "neutral"}>
          {t(on ? "adminAccounts.keys.on" : "adminAccounts.keys.off")}
        </Badge>
        <p className="min-w-0 grow basis-48 text-[13px] text-fg-dim">
          {on
            ? t("adminAccounts.keys.onBody", { hint: account.keyHint ?? "" })
            : t("adminAccounts.keys.offBody")}
        </p>
        {open ? null : (
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              size="md"
              disabled={busy}
              aria-label={t(
                on ? "adminAccounts.keys.replaceAria" : "adminAccounts.keys.addAria",
                { label: account.label },
              )}
              onClick={() => setOpen(true)}
            >
              {t(on ? "adminAccounts.keys.replace" : "adminAccounts.keys.add")}
            </Button>
            {on ? (
              <Button
                variant="ghost"
                size="md"
                className="text-danger"
                disabled={busy}
                aria-busy={busy}
                aria-label={t("adminAccounts.keys.removeAria", { label: account.label })}
                onClick={() => void remove()}
              >
                {busy ? t("adminAccounts.working") : t("adminAccounts.keys.remove")}
              </Button>
            ) : null}
          </div>
        )}
      </div>

      {open ? (
        <form
          onSubmit={save}
          noValidate
          aria-label={t("adminAccounts.keys.formTitle", { label: account.label })}
          className="mt-4 grid gap-5 sm:grid-cols-2"
        >
          <p className="text-[13px] leading-relaxed text-fg-dim sm:col-span-2">
            {t("adminAccounts.keys.formHint")}
          </p>
          <Field label={t("adminAccounts.keys.publicToken")} error={err(fieldErrors.publicToken)}>
            {(p) => (
              <Input
                {...p}
                name="publicToken"
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                translate="no"
                className="font-mono"
              />
            )}
          </Field>
          <Field
            label={t("adminAccounts.keys.privateToken")}
            error={err(fieldErrors.privateToken)}
          >
            {(p) => (
              <Input
                {...p}
                name="privateToken"
                type="password"
                // Not a sign-in password: keep password managers out of it.
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                spellCheck={false}
                className="font-mono"
              />
            )}
          </Field>
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" variant="secondary" size="md" disabled={busy} aria-busy={busy}>
              {busy ? t("adminAccounts.working") : t("adminAccounts.keys.save")}
            </Button>
            <Button
              variant="ghost"
              size="md"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setFieldErrors({});
                setError(undefined);
              }}
            >
              {t("adminAccounts.cancel")}
            </Button>
            {error ? (
              <p role="alert" className="text-[13px] font-semibold text-danger">
                {t(`adminAccounts.errors.${error}`)}
              </p>
            ) : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
