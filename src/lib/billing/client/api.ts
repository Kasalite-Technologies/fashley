import { useAuth } from "@clerk/tanstack-react-start";
import { useCallback } from "react";
import type { billingSummary, FulfilResult } from "@/lib/billing/server/billing";

export type BillingSummary = Awaited<ReturnType<typeof billingSummary>>;
export type { FulfilResult };

export class BillingError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
  }
}

/** Billing API calls with the signed-in user's Clerk token. */
export function useBillingApi() {
  const { getToken } = useAuth();
  const call = useCallback(
    async <T>(path: string, body?: unknown): Promise<T> => {
      const token = await getToken();
      const res = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const payload = (await res.json().catch(() => null)) as {
        data?: T;
        error?: { code?: string; message?: string };
      } | null;
      if (!res.ok || !payload || payload.error)
        throw new BillingError(
          payload?.error?.message ?? "That request could not be completed.",
          payload?.error?.code ?? "UNEXPECTED",
        );
      return payload.data as T;
    },
    [getToken],
  );
  return {
    summary: useCallback(() => call<BillingSummary>("/api/billing"), [call]),
    checkout: useCallback(
      (item: string) => call<{ reference: string; url: string }>("/api/billing/checkout", { item }),
      [call],
    ),
    confirm: useCallback(
      (reference: string) => call<FulfilResult>("/api/billing/confirm", { reference }),
      [call],
    ),
  };
}
