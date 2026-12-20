import { err } from "@/lib/tailor/server/errors";

/**
 * Minimal Paystack client. Every payment is confirmed with Paystack's verify
 * endpoint before anything is granted; webhook bodies and browser redirects
 * are only hints that a payment may have happened.
 */

export interface PaystackVerified {
  reference: string;
  status: string;
  amountMinor: number;
  currency: string;
  channel: string | null;
  id: string | null;
}

export interface PaystackClient {
  initialize(input: {
    reference: string;
    email: string;
    amountMinor: number;
    currency: string;
    callbackUrl: string;
    metadata: Record<string, string>;
  }): Promise<{ authorizationUrl: string }>;
  verify(reference: string): Promise<PaystackVerified>;
  /** HMAC-SHA512 of the raw body with the secret key, as Paystack signs webhooks. */
  verifySignature(rawBody: string, signature: string | null): Promise<boolean>;
}

const API = "https://api.paystack.co";
const CHECKOUT_HOSTS = new Set(["checkout.paystack.com"]);

function toHex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function createPaystackClient(
  resolveKey: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
): PaystackClient {
  async function key() {
    const k = await resolveKey();
    if (!k) throw err("FEATURE_UNAVAILABLE", "Payments are not configured.");
    return k;
  }

  async function call(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const k = await key();
    let response: Response;
    try {
      response = await fetchFn(`${API}${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${k}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw err("PROVIDER_UNAVAILABLE", "Paystack could not be reached. Please try again.");
    }
    const payload = (await response.json().catch(() => null)) as {
      status?: boolean;
      message?: string;
      data?: Record<string, unknown>;
    } | null;
    if (!response.ok || !payload?.status || !payload.data) {
      throw err(
        "PROVIDER_UNAVAILABLE",
        `Paystack could not complete the request${payload?.message ? `: ${payload.message.slice(0, 120)}` : "."}`,
      );
    }
    return payload.data;
  }

  return {
    async initialize(input) {
      const data = await call("/transaction/initialize", {
        reference: input.reference,
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency,
        callback_url: input.callbackUrl,
        metadata: input.metadata,
      });
      const url = typeof data["authorization_url"] === "string" ? data["authorization_url"] : "";
      let host = "";
      try {
        host = new URL(url).hostname;
      } catch {
        host = "";
      }
      if (!CHECKOUT_HOSTS.has(host))
        throw err("PROVIDER_UNAVAILABLE", "Paystack did not return a safe checkout link.");
      return { authorizationUrl: url };
    },

    async verify(reference) {
      const data = await call(`/transaction/verify/${encodeURIComponent(reference)}`);
      return {
        reference: String(data["reference"] ?? ""),
        status: String(data["status"] ?? ""),
        amountMinor: Number(data["amount"] ?? 0),
        currency: String(data["currency"] ?? ""),
        channel: typeof data["channel"] === "string" ? data["channel"] : null,
        id: data["id"] !== undefined && data["id"] !== null ? String(data["id"]) : null,
      };
    },

    async verifySignature(rawBody, signature) {
      if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) return false;
      const k = await key();
      const hmac = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(k),
        { name: "HMAC", hash: "SHA-512" },
        false,
        ["sign"],
      );
      const expected = toHex(
        await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(rawBody)),
      );
      return safeEqual(expected, signature.toLowerCase());
    },
  };
}
