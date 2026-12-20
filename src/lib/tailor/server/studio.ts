import { z } from "zod";
import { err, errorEnvelope, newId, newRequestId, notFound } from "./errors";
import { ensureLocalUser, type VerifiedActor } from "./identity";
import { resolveTailorHttpDeps, type TailorHttpDeps } from "./http";
import { base64ToBytes, type MetaGenerateResult } from "./meta";
import { IMAGE_MODEL, IMAGE_MODEL_CATALOGUE, isImageModelId } from "./openrouter";
import { DESIGN_CEILING } from "@/lib/admin/server/platform";
import { claimGeneration, settleGeneration } from "@/lib/billing/server/billing";
import { sniffMime } from "./media";
import { renderDesignPrompt, type ReferenceRole } from "@/lib/design-prompt.server";
import { completePlan, type DesignPlan } from "@/lib/design-planner.server";
import { pickReferences, type PickedReference } from "@/lib/admin/server/styles";
import { DESIGN_OPTIONS, type DesignKind } from "@/lib/design-options";

/**
 * Design studio on the Cloudflare stack: Clerk-verified owner, OpenRouter
 * generation, private R2 image storage, D1 metadata. No coins, no legacy
 * accounts. Provider failures fail closed as PROVIDER_UNAVAILABLE.
 */

const MAX_IMAGE_DATA_URL_CHARS = 8_000_000;

const preferencesSchema = z.object({
  kind: z.enum(["outfits", "shoes", "bags"]),
  category: z.string().min(1).max(50),
  occasion: z.string().max(50),
  style: z.string().min(1).max(50),
  hardware: z.enum(["Gold", "Silver", "Black", "None"]),
  notes: z.string().max(200),
});

const generateSchema = z.object({
  imageDataUrl: z
    .string()
    .min(1)
    .max(MAX_IMAGE_DATA_URL_CHARS)
    .regex(/^data:image\/(jpeg|png|webp);base64,/),
  preferences: preferencesSchema,
  count: z.number().int().min(1).max(DESIGN_CEILING.pro),
  /** Optional photo of a look the customer likes: lends shape, never colour or print. */
  inspirationDataUrl: z
    .string()
    .max(MAX_IMAGE_DATA_URL_CHARS)
    .regex(/^data:image\/(jpeg|png|webp);base64,/)
    .nullish(),
});

const saveSchema = z.object({
  imageBase64: z.string().min(1).max(MAX_IMAGE_DATA_URL_CHARS),
  preferences: preferencesSchema,
});

type Preferences = z.infer<typeof preferencesSchema>;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

async function owner(deps: TailorHttpDeps, request: Request) {
  if (!deps.db) throw err("FEATURE_UNAVAILABLE", "Database is not configured.");
  if (!deps.verifier) throw err("FEATURE_UNAVAILABLE", "Sign-in is not configured.");
  const actor: VerifiedActor | null = await deps.verifier(request);
  if (!actor) throw err("UNAUTHENTICATED", "Sign in required.");
  const { userId } = await ensureLocalUser(deps.db, actor);
  return { db: deps.db, userId };
}

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw err("INVALID_INPUT", "Malformed JSON body.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw err("INVALID_INPUT", "Invalid request.");
  return parsed.data;
}

function validatePreferences(p: Preferences): Preferences {
  const options = DESIGN_OPTIONS[p.kind as DesignKind];
  if (!options.categories.includes(p.category) || !options.styles.includes(p.style))
    throw err("INVALID_INPUT", "Invalid design choices.");
  return p;
}

function asGenerateResult(raw: unknown): MetaGenerateResult {
  if (typeof raw !== "object" || raw === null)
    throw err("PROVIDER_UNAVAILABLE", "Image provider is unavailable.");
  const rec = raw as Record<string, unknown>;
  if (typeof rec["imageBase64"] !== "string" || !rec["imageBase64"])
    throw err("PROVIDER_UNAVAILABLE", "Image provider is unavailable.");
  return {
    providerRequestId:
      typeof rec["providerRequestId"] === "string" ? rec["providerRequestId"] : null,
    modelId: typeof rec["modelId"] === "string" && rec["modelId"] ? rec["modelId"] : IMAGE_MODEL,
    imageBase64: rec["imageBase64"],
  };
}

interface StudioDesignRow {
  id: string;
  user_id: string;
  kind: string;
  category: string;
  style: string;
  occasion: string;
  hardware: string;
  notes: string;
  object_key: string;
  mime: string;
  created_at: number;
}

const toDesign = (r: StudioDesignRow) => ({
  id: r.id,
  kind: r.kind,
  category: r.category,
  style: r.style,
  occasion: r.occasion,
  hardware: r.hardware,
  notes: r.notes,
  createdAt: new Date(r.created_at).toISOString(),
});

/** The planner when configured, else the grid; never throws. */
async function planDesigns(
  deps: TailorHttpDeps,
  prefs: Preferences,
  count: number,
  fabricDataUrl: string,
  inspirationDataUrl: string | null,
): Promise<DesignPlan> {
  if (deps.planner) {
    try {
      const plan = await deps.planner({ prefs, count, fabricDataUrl, inspirationDataUrl });
      if (plan.designs.length === count) return plan;
    } catch {
      /* fall through to the grid */
    }
  }
  return completePlan(prefs, count, null);
}

export function createStudioHandlers() {
  const wrap = async (fn: () => Promise<Response>): Promise<Response> => {
    const requestId = newRequestId();
    try {
      return await fn();
    } catch (e) {
      const { body: b, status } = errorEnvelope(e, requestId);
      return json(status, b);
    }
  };

  return {
    generate: (request: Request) =>
      wrap(async () => {
        const deps = resolveTailorHttpDeps();
        const { db, userId } = await owner(deps, request);
        if (!deps.meta) throw err("FEATURE_UNAVAILABLE", "Generation is not configured.");
        const meta = deps.meta;
        const req = await body(request, generateSchema);
        const preferences = validatePreferences(req.preferences);
        // Takes a free generation, Pro allowance or held credits before any
        // image is requested; settled below once the designs are back.
        const claim = await claimGeneration(db, userId, req.count);
        const { tier, model } = claim;
        // Stream NDJSON: one line per finished design, then a done line.
        // The client renders each preview as it lands instead of waiting
        // for the slowest image in the batch.
        const encoder = new TextEncoder();
        let succeeded = 0;
        let failed = 0;
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (line: unknown) =>
              controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
            // Plan first: one distinct design per option, from the planner
            // when it answers, else from the shuffled variation grid.
            const inspiration = req.inspirationDataUrl ?? null;
            const [plan, library] = await Promise.all([
              planDesigns(deps, preferences, req.count, req.imageDataUrl, inspiration),
              inspiration
                ? Promise.resolve([] as PickedReference[])
                : pickReferences(db, deps.media, preferences, req.count),
            ]);
            const api = isImageModelId(model) ? IMAGE_MODEL_CATALOGUE[model].api : "images";
            await Promise.allSettled(
              plan.designs.map((spec, i) => {
                const libraryRef = library[i % Math.max(library.length, 1)];
                const reference: ReferenceRole = inspiration
                  ? "inspiration"
                  : libraryRef
                    ? "library"
                    : "none";
                const referenceDataUrls = inspiration
                  ? [inspiration]
                  : libraryRef
                    ? [libraryRef.dataUrl]
                    : [];
                return meta
                  .generateConcept({
                    prompt: renderDesignPrompt({
                      prefs: preferences,
                      spec,
                      fabric: plan.fabric,
                      reference,
                      api,
                    }),
                    imageDataUrl: req.imageDataUrl,
                    referenceDataUrls,
                    tier,
                    model,
                  })
                  .then(asGenerateResult)
                  .then((result) => {
                    succeeded += 1;
                    send({ imageBase64: result.imageBase64, name: spec.name });
                  })
                  .catch(() => {
                    failed += 1;
                  });
              }),
            );
            const { creditsCharged } = await settleGeneration(db, claim, succeeded);
            if (!succeeded) {
              send({ error: { message: "Image provider is unavailable." } });
            } else {
              send({
                done: true,
                creditsCharged,
                warnings:
                  failed > 0
                    ? [
                        claim.creditsHeld > 0
                          ? "Some previews could not be generated. You weren't charged for them."
                          : "Some previews could not be generated.",
                      ]
                    : [],
              });
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-store",
          },
        });
      }),
    designs: (request: Request) =>
      wrap(async () => {
        const deps = resolveTailorHttpDeps();
        const { db, userId } = await owner(deps, request);
        const { results } = await db
          .prepare(
            "SELECT * FROM studio_designs WHERE user_id = ? ORDER BY created_at DESC LIMIT 100",
          )
          .bind(userId)
          .all<StudioDesignRow>();
        return json(200, { data: { items: results.map(toDesign) } });
      }),
    saveDesign: (request: Request) =>
      wrap(async () => {
        const deps = resolveTailorHttpDeps();
        const { db, userId } = await owner(deps, request);
        if (!deps.media) throw err("FEATURE_UNAVAILABLE", "Media storage is not configured.");
        const req = await body(request, saveSchema);
        validatePreferences(req.preferences);
        let bytes: Uint8Array;
        try {
          bytes = base64ToBytes(req.imageBase64.replace(/^data:image\/[a-z]+;base64,/, ""));
        } catch {
          throw err("INVALID_INPUT", "Image data could not be read.");
        }
        if (!bytes.length || bytes.length > 12_000_000)
          throw err("INVALID_INPUT", "Image data could not be read.");
        const mime = sniffMime(bytes);
        if (!mime) throw err("INVALID_INPUT", "Image data could not be read.");
        const id = newId("sdg");
        const objectKey = `studio/${userId}/${id}.${mime.split("/")[1]}`;
        await deps.media.putPrivate(objectKey, bytes);
        const now = Date.now();
        await db
          .prepare(
            "INSERT INTO studio_designs (id, user_id, kind, category, style, occasion, hardware, notes, object_key, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            id,
            userId,
            req.preferences.kind,
            req.preferences.category,
            req.preferences.style,
            req.preferences.occasion,
            req.preferences.hardware,
            req.preferences.notes,
            objectKey,
            mime,
            now,
          )
          .run();
        const row = await db
          .prepare("SELECT * FROM studio_designs WHERE id = ?")
          .bind(id)
          .first<StudioDesignRow>();
        return json(201, { data: toDesign(row!) });
      }),
    designImage: (request: Request, id: string) =>
      wrap(async () => {
        const deps = resolveTailorHttpDeps();
        const { db, userId } = await owner(deps, request);
        if (!deps.media) throw err("FEATURE_UNAVAILABLE", "Media storage is not configured.");
        const row = await db
          .prepare("SELECT * FROM studio_designs WHERE id = ? AND user_id = ?")
          .bind(id, userId)
          .first<StudioDesignRow>();
        if (!row) throw notFound();
        const bytes = await deps.media.getPrivate(row.object_key);
        return new Response(bytes as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": row.mime,
            "Content-Length": String(bytes.byteLength),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }),
    deleteDesign: (request: Request, id: string) =>
      wrap(async () => {
        const deps = resolveTailorHttpDeps();
        const { db, userId } = await owner(deps, request);
        if (!deps.media) throw err("FEATURE_UNAVAILABLE", "Media storage is not configured.");
        const row = await db
          .prepare("SELECT * FROM studio_designs WHERE id = ? AND user_id = ?")
          .bind(id, userId)
          .first<StudioDesignRow>();
        if (!row) throw notFound();
        await deps.media.deletePrivate(row.object_key).catch(() => undefined);
        await db.prepare("DELETE FROM studio_designs WHERE id = ?").bind(id).run();
        return json(200, { data: { ok: true } });
      }),
  };
}

export const studioHandlers = () => createStudioHandlers();
