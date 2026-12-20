import type { z } from "zod";
import { err, errorEnvelope, newRequestId } from "@/lib/tailor/server/errors";
import { ensureLocalUser } from "@/lib/tailor/server/identity";
import { resolveTailorHttpDeps, type TailorHttpDeps } from "@/lib/tailor/server/http";
import { requirePlatformAdmin } from "@/lib/events/server/authorization";
import {
  createReference,
  createReferenceSchema,
  deleteReference,
  listReferences,
  updateReference,
  updateReferenceSchema,
} from "./styles";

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

function assertSameSite(request: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const origin = request.headers.get("origin");
  if (
    (origin && origin !== new URL(request.url).origin) ||
    (!origin && request.headers.has("cookie") && !request.headers.has("authorization"))
  )
    throw err("FORBIDDEN", "Cross-site requests are not allowed.");
}

/** Signed in, verified email, platform_admin: the same bar as the rest of Platform admin. */
async function admin(deps: TailorHttpDeps, request: Request) {
  assertSameSite(request);
  if (!deps.db) throw err("FEATURE_UNAVAILABLE", "Database is not configured.");
  if (!deps.verifier) throw err("FEATURE_UNAVAILABLE", "Sign-in is not configured.");
  const actor = await deps.verifier(request);
  if (!actor) throw err("UNAUTHENTICATED", "Sign in required.");
  if (actor.emailVerified !== true)
    throw err(
      "VERIFICATION_REQUIRED",
      "Verify your email address in your account settings before continuing.",
    );
  const { userId } = await ensureLocalUser(deps.db, actor);
  const staff = await requirePlatformAdmin(deps.db, userId);
  return { db: deps.db, staff };
}

async function body<S extends z.ZodTypeAny>(request: Request, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw err("INVALID_INPUT", "Malformed JSON body.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw err("INVALID_INPUT", "That request is not valid.");
  return parsed.data as z.output<S>;
}

function requireMedia(deps: TailorHttpDeps) {
  if (!deps.media) throw err("FEATURE_UNAVAILABLE", "Image storage is not configured.");
  return deps.media;
}

export function createStyleLibraryHandlers(deps: TailorHttpDeps = resolveTailorHttpDeps()) {
  return {
    list: (request: Request) =>
      wrap(async () => {
        const { db } = await admin(deps, request);
        return listReferences(db);
      }),
    create: (request: Request) =>
      wrap(async () => {
        const { db, staff } = await admin(deps, request);
        const input = await body(request, createReferenceSchema);
        return createReference(db, requireMedia(deps), staff, input);
      }),
    update: (request: Request, id: string) =>
      wrap(async () => {
        const { db, staff } = await admin(deps, request);
        return updateReference(db, staff, id, await body(request, updateReferenceSchema));
      }),
    remove: (request: Request, id: string) =>
      wrap(async () => {
        const { db, staff } = await admin(deps, request);
        return deleteReference(db, requireMedia(deps), staff, id);
      }),
  };
}
