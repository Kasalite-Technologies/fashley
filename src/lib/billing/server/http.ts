import { z } from "zod";
import { err, errorEnvelope, newRequestId } from "@/lib/tailor/server/errors";
import { ensureLocalUser } from "@/lib/tailor/server/identity";
import { resolveTailorHttpDeps, type TailorHttpDeps } from "@/lib/tailor/server/http";
import {
  REFERENCE_RE,
  billingSummary,
  checkoutSchema,
  confirmPayment,
  startCheckout,
} from "./billing";

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function wrap(fn: () => Promise<unknown>): Promise<Response> {
  const requestId = newRequestId();
  try {
    return json(200, { data: await fn(), requestId });
  } catch (e) {
    const { body, status } = errorEnvelope(e, requestId);
    return json(status, body);
  }
}

/** Same cross-site rule as the events API: state changes come from our own pages. */
function assertSameSite(request: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  if (
    (origin && origin !== new URL(request.url).origin) ||
    (!origin && request.headers.has("cookie") && !request.headers.has("authorization"))
  )
    throw err("FORBIDDEN", "Cross-site requests are not allowed.");
}

async function account(deps: TailorHttpDeps, request: Request) {
  assertSameSite(request);
  if (!deps.db) throw err("FEATURE_UNAVAILABLE", "Database is not configured.");
  if (!deps.verifier) throw err("FEATURE_UNAVAILABLE", "Sign-in is not configured.");
  const actor = await deps.verifier(request);
  if (!actor) throw err("UNAUTHENTICATED", "Sign in required.");
  const { userId } = await ensureLocalUser(deps.db, actor);
  return { db: deps.db, userId, actor };
}

async function jsonBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw err("INVALID_INPUT", "Malformed JSON body.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw err("INVALID_INPUT", "That request is not valid.");
  return parsed.data;
}

const confirmSchema = z.object({ reference: z.string().regex(REFERENCE_RE) }).strict();

export function createBillingHandlers(deps: TailorHttpDeps = resolveTailorHttpDeps()) {
  return {
    summary: (request: Request) =>
      wrap(async () => {
        const { db, userId } = await account(deps, request);
        return billingSummary(db, userId, Boolean(deps.paystack));
      }),

    checkout: (request: Request) =>
      wrap(async () => {
        const { db, userId, actor } = await account(deps, request);
        if (!deps.paystack) throw err("FEATURE_UNAVAILABLE", "Payments are not configured.");
        if (actor.emailVerified !== true || !actor.email)
          throw err(
            "VERIFICATION_REQUIRED",
            "Verify your email address in your account settings before paying.",
          );
        const { item } = await jsonBody(request, checkoutSchema);
        return startCheckout(db, deps.paystack, {
          userId,
          email: actor.email,
          key: item,
          callbackUrl: `${new URL(request.url).origin}/billing`,
        });
      }),

    confirm: (request: Request) =>
      wrap(async () => {
        const { db, userId } = await account(deps, request);
        if (!deps.paystack) throw err("FEATURE_UNAVAILABLE", "Payments are not configured.");
        const { reference } = await jsonBody(request, confirmSchema);
        return confirmPayment(db, deps.paystack, reference, userId);
      }),

    /**
     * Paystack webhook. The signature proves Paystack sent it; the payment is
     * still re-verified with Paystack before anything is granted.
     */
    webhook: async (request: Request): Promise<Response> => {
      if (!deps.paystack || !deps.db) return new Response("Payments unavailable", { status: 503 });
      const raw = await request.text();
      if (!(await deps.paystack.verifySignature(raw, request.headers.get("x-paystack-signature"))))
        return new Response("Invalid signature", { status: 401 });
      type WebhookEvent = { event?: unknown; data?: { reference?: unknown } } | null;
      let event: WebhookEvent;
      try {
        event = JSON.parse(raw) as WebhookEvent;
      } catch {
        return new Response("Invalid event", { status: 400 });
      }
      const reference = typeof event?.data?.reference === "string" ? event.data.reference : "";
      // Other events, and payments that aren't ours, are acknowledged and ignored.
      if (event?.event !== "charge.success" || !REFERENCE_RE.test(reference))
        return new Response("ok");
      try {
        await confirmPayment(deps.db, deps.paystack, reference);
        return new Response("ok");
      } catch {
        // A non-2xx makes Paystack retry later.
        return new Response("Payment could not be verified", { status: 500 });
      }
    },
  };
}

export const billingHandlers = () => createBillingHandlers();
