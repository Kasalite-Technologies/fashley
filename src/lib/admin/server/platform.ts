import { z } from "zod";
import type { Db, DbPrepared } from "@/lib/tailor/server/db";
import { newId } from "@/lib/tailor/server/errors";
import { nowMs } from "@/lib/tailor/server/util";
import {
  IMAGE_MODEL_CATALOGUE,
  IMAGE_MODELS,
  MAX_DESIGNS_PER_GENERATION,
  isImageModelId,
  type ImageModelId,
  type ImageTier,
} from "@/lib/tailor/server/openrouter";

/** Hard ceilings an admin cannot raise past (cost protection). */
export const DESIGN_CEILING: Record<ImageTier, number> = { free: 3, pro: 4 };

// ---- Settings ----

const tierSettingsSchema = z.object({
  model: z.string().refine(isImageModelId, "Unknown image model."),
  maxDesigns: z.number().int().min(1),
});
export const generationSettingsSchema = z
  .object({ free: tierSettingsSchema, pro: tierSettingsSchema })
  .refine((s) => s.free.maxDesigns <= DESIGN_CEILING.free, {
    message: `Free tier allows at most ${DESIGN_CEILING.free} designs.`,
    path: ["free", "maxDesigns"],
  })
  .refine((s) => s.pro.maxDesigns <= DESIGN_CEILING.pro, {
    message: `Pro tier allows at most ${DESIGN_CEILING.pro} designs.`,
    path: ["pro", "maxDesigns"],
  });
export type GenerationSettings = {
  free: { model: ImageModelId; maxDesigns: number };
  pro: { model: ImageModelId; maxDesigns: number };
};
export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  free: { model: IMAGE_MODELS.free, maxDesigns: MAX_DESIGNS_PER_GENERATION.free },
  pro: { model: IMAGE_MODELS.pro, maxDesigns: MAX_DESIGNS_PER_GENERATION.pro },
};

const money = z.number().min(0).max(1_000_000);
export const pricingSettingsSchema = z.object({
  /** Checkout stays closed until an admin turns it on. */
  purchasesEnabled: z.boolean().default(false),
  currency: z.enum(["GHS", "NGN", "USD"]),
  freeGenerations: z.number().int().min(0).max(100),
  proMonthlyPrice: money,
  proYearlyPrice: money,
  proMonthlyDesigns: z.number().int().min(0).max(10_000),
  proDesignCredits: z.number().int().min(1).max(100),
  creditPacks: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]{1,32}$/, "Use lowercase letters, digits and dashes."),
        name: z.string().min(1).max(40),
        credits: z.number().int().min(1).max(100_000),
        price: money,
      }),
    )
    .max(8),
});
export type PricingSettings = z.infer<typeof pricingSettingsSchema>;
export const DEFAULT_PRICING: PricingSettings = {
  purchasesEnabled: false,
  currency: "GHS",
  freeGenerations: 3,
  proMonthlyPrice: 99,
  proYearlyPrice: 990,
  proMonthlyDesigns: 80,
  proDesignCredits: 4,
  creditPacks: [
    { id: "starter", name: "Starter", credits: 25, price: 15 },
    { id: "creator", name: "Creator", credits: 60, price: 30 },
    { id: "studio", name: "Studio", credits: 150, price: 60 },
  ],
};

async function readSetting<T>(db: Db, key: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  const row = await db
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .bind(key)
    .first<{ value_json: string }>();
  if (!row) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(row.value_json));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function getGenerationSettings(db: Db): Promise<GenerationSettings> {
  return readSetting(
    db,
    "generation",
    generationSettingsSchema as unknown as z.ZodType<GenerationSettings>,
    DEFAULT_GENERATION_SETTINGS,
  );
}
export function getPricingSettings(db: Db): Promise<PricingSettings> {
  // The schema fills defaults (e.g. purchasesEnabled) for settings saved earlier.
  return readSetting(
    db,
    "pricing",
    pricingSettingsSchema as unknown as z.ZodType<PricingSettings>,
    DEFAULT_PRICING,
  );
}

export function settingStatement(db: Db, key: string, value: unknown, actorUserId: string) {
  return db
    .prepare(
      "INSERT INTO app_settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    )
    .bind(key, JSON.stringify(value), actorUserId, nowMs());
}

// ---- Plans ----

export interface PlanRow {
  user_id: string;
  plan: "free" | "pro";
  status: "active" | "cancelled" | "expired";
  source: "manual" | "paystack";
  current_period_end: number | null;
  note: string;
  updated_at: number;
}

/**
 * Pro applies while the plan is active and not past its period end, or
 * cancelled but still inside the period already paid for.
 */
export function tierFromPlan(
  row: Pick<PlanRow, "plan" | "status" | "current_period_end"> | null,
  now = nowMs(),
): ImageTier {
  if (!row || row.plan !== "pro") return "free";
  const inPeriod = row.current_period_end === null || row.current_period_end > now;
  if (row.status === "active" && inPeriod) return "pro";
  if (row.status === "cancelled" && row.current_period_end !== null && inPeriod) return "pro";
  return "free";
}

export async function getPlan(db: Db, userId: string): Promise<PlanRow | null> {
  return db.prepare("SELECT * FROM user_plans WHERE user_id = ?").bind(userId).first<PlanRow>();
}

export async function effectiveTier(db: Db, userId: string): Promise<ImageTier> {
  return tierFromPlan(await getPlan(db, userId));
}

// ---- Generation log ----

export function estimateCostMicros(model: ImageModelId, designs: number): number {
  return Math.round(IMAGE_MODEL_CATALOGUE[model].costPerDesignUsd * 1_000_000 * designs);
}

export interface GenerationRecord {
  /** Stable id makes a replayed record a no-op (workflow retries). */
  id?: string;
  userId: string;
  surface: "studio" | "tailor";
  tier: ImageTier;
  model: ImageModelId;
  designsRequested: number;
  designsSucceeded: number;
  durationMs: number;
}

export function generationStatement(db: Db, r: GenerationRecord): DbPrepared {
  return db
    .prepare(
      "INSERT OR IGNORE INTO generation_log (id, user_id, surface, tier, model, designs_requested, designs_succeeded, est_cost_micros, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      r.id ?? newId("gen"),
      r.userId,
      r.surface,
      r.tier,
      r.model,
      r.designsRequested,
      r.designsSucceeded,
      // Providers bill delivered images only.
      estimateCostMicros(r.model, r.designsSucceeded),
      Math.max(0, Math.round(r.durationMs)),
      nowMs(),
    );
}

/** Best effort: analytics must never break a customer's generation. */
export async function recordGeneration(db: Db, r: GenerationRecord): Promise<void> {
  try {
    await generationStatement(db, r).run();
  } catch {
    // Swallowed on purpose; the generation itself already succeeded or failed.
  }
}
