"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { useAccess, type AccessStatus } from "./AccessProvider";

/**
 * The access-code form (Issue 060), shown where live search would start: above the search box, or in place of the
 * error when a search, refine or return-flight lookup is refused. onUnlocked runs once the code is accepted, so the
 * refused action can be tried again.
 */
export function AccessCodeForm({
  onUnlocked,
  className,
  status: shown,
}: {
  onUnlocked?: () => void;
  className?: string;
  /** The state to show when the caller knows better than the provider yet (the server's answer, before hydration). */
  status?: AccessStatus;
}) {
  const access = useAccess();
  const status = shown ?? access.status;
  const { unlock } = access;
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const id = useId();

  if (status === "off") {
    return (
      <div role="status" className={cx("rounded-lg border border-line bg-raised px-5 py-4 text-sm", className)}>
        <p className="font-semibold text-ink">Live search is off on this site</p>
        <p className="mt-1 text-muted">Saved searches stay open to everyone.</p>
      </div>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending) return;
    if (!code.trim()) return setError("Type the access code first.");
    setSending(true);
    const problem = await unlock(code);
    setSending(false);
    setError(problem);
    if (!problem) {
      setCode("");
      onUnlocked?.();
    }
  }

  return (
    <form onSubmit={submit} className={cx("rounded-lg border border-accent/40 bg-accent-soft px-5 py-4", className)}>
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        Live search needs an access code
      </label>
      <p className="mt-1 text-sm text-muted">Searching spends paid flight, hotel and AI requests. Saved searches stay open to everyone.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          disabled={sending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          placeholder="Access code"
          className="min-w-0 flex-1 sm:max-w-xs"
        />
        <Button type="submit" disabled={sending}>
          {sending ? "Checking…" : "Unlock"}
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
