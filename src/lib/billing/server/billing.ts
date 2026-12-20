import { z } from "zod";
import type { Db } from "@/lib/tailor/server/db";
import { err, newId } from "@/lib/tailor/server/errors";
import { nowMs } from "@/lib/tailor/server/util";
import type { ImageModelId, ImageTier } from "@/lib/tailor/server/openrouter";
import {
  estimateCostMicros,
  getGenerationSettings,
  getPlan,
  getPricingSettings,
  tierFromPlan,
  type PricingSettings,
} from "@/lib/admin/server/platform";
import type { PaystackClient, PaystackVerified } from "./paystack";

const DAY = 86_400_000;
export const PRO_DAYS = { pro_monthly: 30, pro_yearly: 365 } as const;
/** Pro allowance is counted over a rolling window of this many days. */
export const PRO_WINDOW_DAYS = 30;

// ---- Catalogue ----

export const checkoutSchema = z
  .object({ item: z.string().regex(/^(pro_monthly|pro_yearly|pack:[a-z0-9-]{1,32})$/) })
  .strict();

interface CatalogueItem {
  item: "pro_monthly" | "pro_yearly" | "credits";
  itemId: string;
  name: string;
  credits: number;
  proDays: number;
  price: number;
}

function catalogueItem(pricing: PricingSettings, key: string): CatalogueItem | null {
  if (key === "pro_monthly")
    return {
      item: "pro_monthly",
      itemId: "pro_monthly",
      name: "Fashley Pro, 1 month",
      credits: 0,
      proDays: PRO_DAYS.pro_monthly,
      price: pricing.proMonthlyPrice,
    };
  if (key === "pro_yearly")
    return {
      item: "pro_yearly",
      itemId: "pro_yearly",
      name: "Fashley Pro, 1 year",
      credits: 0,
      proDays: PRO_DAYS.pro_yearly,
      price: pricing.proYearlyPrice,
    };
  const id = key.startsWith("pack:") ? key.slice(5) : "";
  const pack = pricing.creditPacks.find((p) => p.id === id);
  if (!pack) return null;
  return {
    item: "credits",
    itemId: pack.id,
    name: `${pack.name}: ${pack.credits} credits`,
    credits: pack.credits,
    proDays: 0,
    price: pack.price,
  };
}

const toMinor = (price: number) => Math.round(price * 100);

// ---- Usage ----

export interface Usage {
  tier: ImageTier;
  model: ImageModelId;
  maxDesigns: number;
  freeGenerationsUsed: number;
  freeGenerationsLeft: number;
  proDesignsUsed: number;
  proDesignsLeft: number;
  creditsAvailable: number;
  /** Credits per design once the free/Pro allowance is used up. */
  creditsPerDesign: number;
}

async function freeUsed(db: Db, userId: string) {
  // Counts free studio generations that delivered something, plus ones still
  // running (duration 0), so parallel requests can't slip past the limit.
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM generation_log WHERE user_id = ? AND surface = 'studio' AND tier = 'free' AND included_designs > 0 AND (designs_succeeded > 0 OR duration_ms = 0)",
    )
    .bind(userId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function proUsed(db: Db, userId: string, now: number) {
  const row = await db
    .prepare(
      "SELECT COALESCE(SUM(included_designs), 0) AS n FROM generation_log WHERE user_id = ? AND surface = 'studio' AND tier = 'pro' AND created_at >= ?",
    )
    .bind(userId, now - PRO_WINDOW_DAYS * DAY)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function creditsAvailable(db: Db, userId: string) {
  const row = await db
    .prepare("SELECT balance, reserved FROM credit_accounts WHERE user_id = ?")
    .bind(userId)
    .first<{ balance: number; reserved: number }>();
  return row ? row.balance - row.reserved : 0;
}

export async function getUsage(db: Db, userId: string, now = nowMs()): Promise<Usage> {
  const [plan, settings, pricing, free, pro, credits] = await Promise.all([
    getPlan(db, userId),
    getGenerationSettings(db),
    getPricingSettings(db),
    freeUsed(db, userId),
    proUsed(db, userId, now),
    creditsAvailable(db, userId),
  ]);
  const tier = tierFromPlan(plan, now);
  return {
    tier,
    model: settings[tier].model,
    maxDesigns: settings[tier].maxDesigns,
    freeGenerationsUsed: free,
    freeGenerationsLeft: Math.max(0, pricing.freeGenerations - free),
    proDesignsUsed: pro,
    proDesignsLeft: tier === "pro" ? Math.max(0, pricing.proMonthlyDesigns - pro) : 0,
    creditsAvailable: credits,
    creditsPerDesign: tier === "pro" ? pricing.proDesignCredits : 1,
  };
}

// ---- Studio generation: allowance first, then credits ----

export interface GenerationClaim {
  id: string;
  userId: string;
  tier: ImageTier;
  model: ImageModelId;
  designs: number;
  included: number;
  creditsHeld: number;
  creditsPerDesign: number;
  startedAt: number;
}

const OUT_OF_CREDITS = (needed: number, have: number) =>
  err(
    "BUDGET_EXCEEDED",
    have > 0
      ? `This needs ${needed} credits and you have ${have}. Buy more credits or choose fewer designs.`
      : "You've used your free generations. Buy credits or go Pro to keep designing.",
  );

/**
 * Reserves what a generation will use: a free generation, Pro allowance, or
 * credits (held, not spent, until the designs come back). Writes the
 * generation_log row up front so concurrent requests see it.
 */
export async function claimGeneration(
  db: Db,
  userId: string,
  designs: number,
  now = nowMs(),
): Promise<GenerationClaim> {
  const usage = await getUsage(db, userId, now);
  if (designs > usage.maxDesigns)
    throw err(
      "INVALID_INPUT",
      `${usage.tier === "pro" ? "Pro" : "Free"} accounts can generate up to ${usage.maxDesigns} designs at a time.`,
    );
  const pricing = await getPricingSettings(db);
  const id = newId("gen");
  const insert = (included: number, held: number, guardFree: boolean) =>
    db
      .prepare(
        `INSERT INTO generation_log (id, user_id, surface, tier, model, designs_requested, designs_succeeded, est_cost_micros, duration_ms, created_at, credits_charged, included_designs)
         SELECT ?, ?, 'studio', ?, ?, ?, 0, 0, 0, ?, ?, ?
         ${guardFree ? "WHERE (SELECT COUNT(*) FROM generation_log WHERE user_id = ? AND surface = 'studio' AND tier = 'free' AND included_designs > 0 AND (designs_succeeded > 0 OR duration_ms = 0)) < ?" : ""}`,
      )
      .bind(
        id,
        userId,
        usage.tier,
        usage.model,
        designs,
        now,
        held,
        included,
        ...(guardFree ? [userId, pricing.freeGenerations] : []),
      )
      .run();
  const claim = (included: number, held: number): GenerationClaim => ({
    id,
    userId,
    tier: usage.tier,
    model: usage.model,
    designs,
    included,
    creditsHeld: held,
    creditsPerDesign: usage.creditsPerDesign,
    startedAt: now,
  });

  // Free: a whole generation is free while any remain. The insert itself
  // re-checks the count, so two racing requests cannot both take the last one.
  if (usage.tier === "free" && usage.freeGenerationsLeft > 0) {
    const r = await insert(designs, 0, true);
    if (r.changes === 1) return claim(designs, 0);
  }

  const included = usage.tier === "pro" ? Math.min(designs, usage.proDesignsLeft) : 0;
  const held = (designs - included) * usage.creditsPerDesign;
  if (held > 0) {
    const hold = await db
      .prepare(
        "UPDATE credit_accounts SET reserved = reserved + ?, version = version + 1, updated_at = ? WHERE user_id = ? AND balance - reserved >= ?",
      )
      .bind(held, now, userId, held)
      .run();
    if (hold.changes !== 1) throw OUT_OF_CREDITS(held, usage.creditsAvailable);
  }
  try {
    await insert(included, held, false);
  } catch (e) {
    if (held > 0) await releaseHold(db, userId, held);
    throw e;
  }
  return claim(included, held);
}

async function releaseHold(db: Db, userId: string, held: number) {
  await db
    .prepare(
      "UPDATE credit_accounts SET reserved = reserved - ?, version = version + 1, updated_at = ? WHERE user_id = ? AND reserved >= ?",
    )
    .bind(held, nowMs(), userId, held)
    .run();
}

/**
 * Settles a claim once the designs are back. Failed designs come off the
 * paid part first, so nobody pays for an image they didn't get.
 */
export async function settleGeneration(
  db: Db,
  claim: GenerationClaim,
  succeeded: number,
  now = nowMs(),
) {
  const includedUsed = Math.min(claim.included, succeeded);
  const paidUsed = Math.max(0, succeeded - claim.included);
  const charge = Math.min(claim.creditsHeld, paidUsed * claim.creditsPerDesign);
  const statements = [];
  if (claim.creditsHeld > 0) {
    statements.push(
      db
        .prepare(
          "UPDATE credit_accounts SET balance = balance - ?, reserved = reserved - ?, version = version + 1, updated_at = ? WHERE user_id = ?",
        )
        .bind(charge, claim.creditsHeld, now, claim.userId),
    );
    if (charge > 0)
      statements.push(
        db
          .prepare(
            "INSERT INTO credit_ledger (id, user_id, job_id, operation_key, kind, amount, created_at, audit_ref) VALUES (?, ?, NULL, ?, 'debit', ?, ?, NULL)",
          )
          .bind(newId("led"), claim.userId, `studio:${claim.id}`, charge, now),
      );
  }
  statements.push(
    db
      .prepare(
        "UPDATE generation_log SET designs_succeeded = ?, est_cost_micros = ?, duration_ms = ?, credits_charged = ?, included_designs = ? WHERE id = ?",
      )
      .bind(
        succeeded,
        estimateCostMicros(claim.model, succeeded),
        Math.max(1, now - claim.startedAt),
        charge,
        includedUsed,
        claim.id,
      ),
  );
  await db.batch(statements);
  return { creditsCharged: charge };
}

// ---- Billing summary ----

export async function billingSummary(db: Db, userId: string, paymentsConfigured: boolean) {
  const [usage, pricing, plan, payments] = await Promise.all([
    getUsage(db, userId),
    getPricingSettings(db),
    getPlan(db, userId),
    db
      .prepare(
        "SELECT reference, item_name, amount_minor, currency, status, paid_at, created_at FROM payments WHERE user_id = ? AND status = 'paid' ORDER BY created_at DESC LIMIT 20",
      )
      .bind(userId)
      .all<{
        reference: string;
        item_name: string;
        amount_minor: number;
        currency: string;
        status: string;
        paid_at: number | null;
        created_at: number;
      }>(),
  ]);
  return {
    usage,
    proUntil:
      usage.tier === "pro" && plan?.current_period_end
        ? new Date(plan.current_period_end).toISOString()
        : null,
    purchasesOpen: pricing.purchasesEnabled && paymentsConfigured,
    pricing: {
      currency: pricing.currency,
      freeGenerations: pricing.freeGenerations,
      proMonthlyPrice: pricing.proMonthlyPrice,
      proYearlyPrice: pricing.proYearlyPrice,
      proMonthlyDesigns: pricing.proMonthlyDesigns,
      proDesignCredits: pricing.proDesignCredits,
      creditPacks: pricing.creditPacks,
    },
    payments: payments.results.map((p) => ({
      reference: p.reference,
      item: p.item_name,
      amount: p.amount_minor / 100,
      currency: p.currency,
      paidAt: new Date(p.paid_at ?? p.created_at).toISOString(),
    })),
  };
}

// ---- Checkout and fulfilment ----

export const REFERENCE_RE = /^fsh_[a-z0-9]{24}$/;

export async function startCheckout(
  db: Db,
  paystack: PaystackClient,
  input: { userId: string; email: string; key: string; callbackUrl: string },
) {
  const pricing = await getPricingSettings(db);
  if (!pricing.purchasesEnabled)
    throw err("FEATURE_UNAVAILABLE", "Purchases aren't open yet. Please check back soon.");
  const item = catalogueItem(pricing, input.key);
  if (!item || item.price <= 0) throw err("NOT_FOUND", "That option isn't available.");
  const reference = `fsh_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const now = nowMs();
  const amountMinor = toMinor(item.price);
  await db
    .prepare(
      "INSERT INTO payments (reference, user_id, item, item_id, item_name, credits, pro_days, amount_minor, currency, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    )
    .bind(
      reference,
      input.userId,
      item.item,
      item.itemId,
      item.name,
      item.credits,
      item.proDays,
      amountMinor,
      pricing.currency,
      now,
      now,
    )
    .run();
  const { authorizationUrl } = await paystack.initialize({
    reference,
    email: input.email,
    amountMinor,
    currency: pricing.currency,
    callbackUrl: input.callbackUrl,
    metadata: { item: item.item, item_id: item.itemId },
  });
  return { reference, url: authorizationUrl };
}

interface PaymentRow {
  reference: string;
  user_id: string;
  item: "pro_monthly" | "pro_yearly" | "credits";
  credits: number;
  pro_days: number;
  amount_minor: number;
  currency: string;
  status: "pending" | "paid" | "failed";
}

export type FulfilResult =
  | { state: "paid"; newlyPaid: boolean; item: PaymentRow["item"]; credits: number }
  | { state: "pending" }
  | { state: "failed"; reason: string };

/**
 * Applies a verified payment exactly once. Every statement is guarded on the
 * payment not yet being paid, and they run as one batch, so a webhook and a
 * browser return arriving together grant the purchase once.
 */
export async function fulfilPayment(
  db: Db,
  verified: PaystackVerified,
  now = nowMs(),
): Promise<FulfilResult> {
  const p = await db
    .prepare("SELECT * FROM payments WHERE reference = ?")
    .bind(verified.reference)
    .first<PaymentRow>();
  if (!p) throw err("NOT_FOUND", "That payment wasn't found.");
  if (p.status === "paid")
    return { state: "paid", newlyPaid: false, item: p.item, credits: p.credits };
  if (["abandoned", "ongoing", "pending", "processing", "queued"].includes(verified.status))
    return { state: "pending" };
  if (verified.status !== "success") {
    await db
      .prepare(
        "UPDATE payments SET status = 'failed', updated_at = ? WHERE reference = ? AND status = 'pending'",
      )
      .bind(now, p.reference)
      .run();
    return { state: "failed", reason: "The payment did not go through." };
  }
  if (verified.amountMinor !== p.amount_minor || verified.currency !== p.currency)
    return { state: "failed", reason: "The payment does not match this order." };

  const notPaid = "NOT EXISTS (SELECT 1 FROM payments WHERE reference = ? AND status = 'paid')";
  const statements = [];
  if (p.item === "credits") {
    statements.push(
      db
        .prepare(
          `INSERT INTO credit_accounts (user_id, balance, reserved, version, created_at, updated_at)
           SELECT ?, 0, 0, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM credit_accounts WHERE user_id = ?)`,
        )
        .bind(p.user_id, now, now, p.user_id),
      db
        .prepare(
          `UPDATE credit_accounts SET balance = balance + ?, version = version + 1, updated_at = ? WHERE user_id = ? AND ${notPaid}`,
        )
        .bind(p.credits, now, p.user_id, p.reference),
      db
        .prepare(
          `INSERT INTO credit_ledger (id, user_id, job_id, operation_key, kind, amount, created_at, audit_ref)
           SELECT ?, ?, NULL, ?, 'pilot_grant', ?, ?, ? WHERE ${notPaid}`,
        )
        .bind(
          newId("led"),
          p.user_id,
          `paystack:${p.reference}`,
          p.credits,
          now,
          p.reference,
          p.reference,
        ),
    );
  } else {
    const days = p.pro_days * DAY;
    statements.push(
      db
        .prepare(
          `INSERT INTO user_plans (user_id, plan, status, source, current_period_end, note, updated_by, created_at, updated_at)
           SELECT ?, 'pro', 'active', 'paystack', ?, '', NULL, ?, ? WHERE ${notPaid}
           ON CONFLICT(user_id) DO UPDATE SET
             current_period_end = CASE
               WHEN user_plans.plan = 'pro' AND user_plans.status IN ('active','cancelled') AND user_plans.current_period_end IS NULL THEN NULL
               WHEN user_plans.plan = 'pro' AND user_plans.status IN ('active','cancelled') AND user_plans.current_period_end > excluded.updated_at THEN user_plans.current_period_end + ?
               ELSE excluded.current_period_end END,
             plan = 'pro', status = 'active', source = 'paystack', updated_at = excluded.updated_at`,
        )
        .bind(p.user_id, now + days, now, now, p.reference, days),
    );
  }
  statements.push(
    db
      .prepare(
        "UPDATE payments SET status = 'paid', paid_at = ?, channel = ?, provider_id = ?, updated_at = ? WHERE reference = ? AND status <> 'paid'",
      )
      .bind(now, verified.channel, verified.id, now, p.reference),
  );
  const results = await db.batch(statements);
  const newlyPaid = (results.at(-1)?.changes ?? 0) === 1;
  return { state: "paid", newlyPaid, item: p.item, credits: p.credits };
}

export async function confirmPayment(
  db: Db,
  paystack: PaystackClient,
  reference: string,
  userId?: string,
) {
  if (!REFERENCE_RE.test(reference)) throw err("NOT_FOUND", "That payment wasn't found.");
  const row = await db
    .prepare("SELECT user_id FROM payments WHERE reference = ?")
    .bind(reference)
    .first<{ user_id: string }>();
  if (!row || (userId && row.user_id !== userId))
    throw err("NOT_FOUND", "That payment wasn't found.");
  const verified = await paystack.verify(reference);
  if (verified.reference !== reference) throw err("NOT_FOUND", "That payment wasn't found.");
  return fulfilPayment(db, verified);
}
