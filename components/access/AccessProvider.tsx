"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/** loading until the server answers; then open (no code needed), unlocked, locked, or off. */
export type AccessStatus = "loading" | "open" | "unlocked" | "locked" | "off";

type AccessValue = {
  status: AccessStatus;
  /** Asks the server again, after a 401 or a sign-out. */
  refresh: () => void;
  /** Sends a code; resolves with an error to show, or null once unlocked. */
  unlock: (code: string) => Promise<string | null>;
  /** Signs this browser out of live search. */
  lock: () => Promise<void>;
};

const AccessContext = createContext<AccessValue | null>(null);

const isStatus = (s: unknown): s is Exclude<AccessStatus, "loading"> => s === "open" || s === "unlocked" || s === "locked" || s === "off";

/**
 * Whether this browser can run live searches (Issue 060). The session cookie is httpOnly, so the page asks
 * /api/access rather than reading it. The server checks again on every search; this only decides what to show.
 */
export function AccessProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AccessStatus>("loading");

  const refresh = useCallback(() => {
    void fetch("/api/access", { cache: "no-store" })
      .then((res) => res.json() as Promise<{ state?: unknown }>)
      .then((body) => setStatus(isStatus(body.state) ? body.state : "locked"))
      // Can't tell: show the form; a search would get the server's answer anyway.
      .catch(() => setStatus("locked"));
  }, []);

  useEffect(refresh, [refresh]);

  const unlock = useCallback(async (code: string) => {
    try {
      const res = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = (await res.json().catch(() => ({}))) as { state?: unknown; error?: string };
      if (res.ok && isStatus(body.state)) {
        setStatus(body.state);
        return null;
      }
      if (body.state === "off") setStatus("off");
      return body.error ?? "That didn't work. Please try again.";
    } catch {
      return "Couldn't reach SmartTrip. Check your connection and try again.";
    }
  }, []);

  const lock = useCallback(async () => {
    await fetch("/api/access", { method: "DELETE" }).catch(() => {});
    refresh();
  }, [refresh]);

  const value = useMemo(() => ({ status, refresh, unlock, lock }), [status, refresh, unlock, lock]);
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

/** The access state; outside the provider (tests, isolated components) everything reads as open. */
export function useAccess(): AccessValue {
  return (
    useContext(AccessContext) ?? {
      status: "open",
      refresh: () => {},
      unlock: async () => null,
      lock: async () => {},
    }
  );
}
