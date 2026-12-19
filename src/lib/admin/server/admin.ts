import { z } from "zod";
import type { Db } from "@/lib/tailor/server/db";
import { err, newId } from "@/lib/tailor/server/errors";
import { nowMs } from "@/lib/tailor/server/util";
import { audit, type StaffActor } from "@/lib/events/server/authorization";
import {
  DEFAULT_GENERATION_SETTINGS,
  DEFAULT_PRICING,
  generationSettingsSchema,
  getGenerationSettings,
  getPlan,
  getPricingSettings,
  pricingSettingsSchema,
  settingStatement,
  tierFromPlan,
  type PlanRow,
} from "./platform";
import { IMAGE_MODEL_CATALOGUE } from "@/lib/tailor/server/openrouter";

/**
 * Platform admin: analytics, users, plans, credits and settings.
 * Every write is a platform_admin action and leaves an audit row.
 */

const DAY = 86_400_000;

function dayKey(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

function emptySeries(days: number, now: number) {
  const start = Math.floor(now / DAY) * DAY - (days - 1) * DAY;
  return Array.from({ length: days }, (_, i) => dayKey(start + i * DAY));
}

async function count(db: Db, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await db
    .prepare(sql)
    .bind(...binds)
    .first<{ n: number | null }>();
  return Number(row?.n ?? 0);
}

// ---- Overview ----

export const overviewQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(90).default(30),
});

export async function adminOverview(db: Db, input: { days: number }, now = nowMs()) {
  const since = Math.floor(now / DAY) * DAY - (input.days - 1) * DAY;
  const d7 = now - 7 * DAY;
  const d30 = now - 30 * DAY;

  const [users, new7, new30, disabled, proUsers, savedDesigns, projects, active7, active30] =
    await Promise.all([
      count(db, "SELECT COUNT(*) AS n FROM app_users"),
      count(db, "SELECT COUNT(*) AS n FROM app_users WHERE created_at >= ?", d7),
      count(db, "SELECT COUNT(*) AS n FROM app_users WHERE created_at >= ?", d30),
      count(db, "SELECT COUNT(*) AS n FROM app_users WHERE status = 'disabled'"),
      countPro(db, now),
      count(db, "SELECT COUNT(*) AS n FROM studio_designs"),
      count(db, "SELECT COUNT(*) AS n FROM tailor_projects"),
      count(
        db,
        "SELECT COUNT(DISTINCT user_id) AS n FROM generation_log WHERE created_at >= ?",
        d7,
      ),
      count(
        db,
        "SELECT COUNT(DISTINCT user_id) AS n FROM generation_log WHERE created_at >= ?",
        d30,
      ),
    ]);

  const totals = await db
    .prepare(
      "SELECT COUNT(*) AS generations, COALESCE(SUM(designs_requested),0) AS requested, COALESCE(SUM(designs_succeeded),0) AS succeeded, COALESCE(SUM(est_cost_micros),0) AS cost, COALESCE(AVG(duration_ms),0) AS avg_ms FROM generation_log WHERE created_at >= ?",
    )
    .bind(since)
    .first<{
      generations: number;
      requested: number;
      succeeded: number;
      cost: number;
      avg_ms: number;
    }>();

  const revenue = await db
    .prepare(
      "SELECT currency, COUNT(*) AS n, COALESCE(SUM(amount_minor), 0) AS minor FROM payments WHERE status = 'paid' AND paid_at >= ? GROUP BY currency ORDER BY minor DESC",
    )
    .bind(since)
    .all<{ currency: string; n: number; minor: number }>();

  const { results: genRows } = await db
    .prepare(
      "SELECT created_at, tier, model, designs_requested, designs_succeeded, est_cost_micros FROM generation_log WHERE created_at >= ?",
    )
    .bind(since)
    .all<{
      created_at: number;
      tier: string;
      model: string;
      designs_requested: number;
      designs_succeeded: number;
      est_cost_micros: number;
    }>();
  const { results: signupRows } = await db
    .prepare("SELECT created_at FROM app_users WHERE created_at >= ?")
    .bind(since)
    .all<{ created_at: number }>();

  const keys = emptySeries(input.days, now);
  const daily = new Map(
    keys.map((k) => [k, { date: k, signups: 0, generations: 0, designs: 0, costUsd: 0 }]),
  );
  for (const r of signupRows) {
    const d = daily.get(dayKey(r.created_at));
    if (d) d.signups += 1;
  }
  const byModel = new Map<
    string,
    { model: string; label: string; designs: number; costUsd: number }
  >();
  const byTier = { free: 0, pro: 0 };
  for (const r of genRows) {
    const d = daily.get(dayKey(r.created_at));
    if (d) {
      d.generations += 1;
      d.designs += r.designs_succeeded;
      d.costUsd += r.est_cost_micros / 1_000_000;
    }
    if (r.tier === "pro") byTier.pro += 1;
    else byTier.free += 1;
    const m = byModel.get(r.model) ?? {
      model: r.model,
      label: IMAGE_MODEL_CATALOGUE[r.model as keyof typeof IMAGE_MODEL_CATALOGUE]?.label ?? r.model,
      designs: 0,
      costUsd: 0,
    };
    m.designs += r.designs_succeeded;
    m.costUsd += r.est_cost_micros / 1_000_000;
    byModel.set(r.model, m);
  }

  const requested = Number(totals?.requested ?? 0);
  const succeeded = Number(totals?.succeeded ?? 0);
  return {
    days: input.days,
    kpis: {
      users,
      newUsers7d: new7,
      newUsers30d: new30,
      disabledUsers: disabled,
      proUsers,
      activeUsers7d: active7,
      activeUsers30d: active30,
      savedDesigns,
      projects,
      generations: Number(totals?.generations ?? 0),
      designsRequested: requested,
      designsDelivered: succeeded,
      failureRate: requested > 0 ? (requested - succeeded) / requested : 0,
      estimatedCostUsd: Number(totals?.cost ?? 0) / 1_000_000,
      avgDurationMs: Math.round(Number(totals?.avg_ms ?? 0)),
      payments: revenue.results.reduce((sum, r) => sum + Number(r.n), 0),
    },
    revenue: revenue.results.map((r) => ({
      currency: r.currency,
      payments: Number(r.n),
      amount: Number(r.minor) / 100,
    })),
    daily: [...daily.values()].map((d) => ({ ...d, costUsd: Math.round(d.costUsd * 1000) / 1000 })),
    byTier,
    byModel: [...byModel.values()].sort((a, b) => b.designs - a.designs),
  };
}

async function countPro(db: Db, now: number) {
  const { results } = await db
    .prepare("SELECT * FROM user_plans WHERE plan = 'pro'")
    .all<PlanRow>();
  return results.filter((r) => tierFromPlan(r, now) === "pro").length;
}

// ---- Users ----

export const userListQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  plan: z.enum(["all", "free", "pro"]).default("all"),
  status: z.enum(["all", "active", "disabled", "deletion_pending"]).default("all"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;

interface UserListRow {
  id: string;
  status: string;
  created_at: number;
  email: string | null;
  balance: number | null;
  reserved: number | null;
  plan: string | null;
  plan_status: string | null;
  current_period_end: number | null;
  generations: number;
  last_generation_at: number | null;
  saved_designs: number;
}

const USER_SELECT = `SELECT u.id, u.status, u.created_at, e.email,
  c.balance, c.reserved,
  p.plan, p.status AS plan_status, p.current_period_end,
  (SELECT COUNT(*) FROM generation_log g WHERE g.user_id = u.id) AS generations,
  (SELECT MAX(created_at) FROM generation_log g WHERE g.user_id = u.id) AS last_generation_at,
  (SELECT COUNT(*) FROM studio_designs s WHERE s.user_id = u.id) AS saved_designs
FROM app_users u
LEFT JOIN user_emails e ON e.user_id = u.id
LEFT JOIN credit_accounts c ON c.user_id = u.id
LEFT JOIN user_plans p ON p.user_id = u.id`;

function toUser(r: UserListRow, now: number) {
  const planRow: Pick<PlanRow, "plan" | "status" | "current_period_end"> | null = r.plan
    ? {
        plan: r.plan as PlanRow["plan"],
        status: (r.plan_status ?? "active") as PlanRow["status"],
        current_period_end: r.current_period_end,
      }
    : null;
  return {
    id: r.id,
    email: r.email,
    status: r.status,
    createdAt: new Date(r.created_at).toISOString(),
    tier: tierFromPlan(planRow, now),
    plan: planRow
      ? {
          plan: planRow.plan,
          status: planRow.status,
          currentPeriodEnd: planRow.current_period_end
            ? new Date(planRow.current_period_end).toISOString()
            : null,
        }
      : null,
    credits: {
      balance: Number(r.balance ?? 0),
      available: Number(r.balance ?? 0) - Number(r.reserved ?? 0),
    },
    generations: Number(r.generations ?? 0),
    lastGenerationAt: r.last_generation_at ? new Date(r.last_generation_at).toISOString() : null,
    savedDesigns: Number(r.saved_designs ?? 0),
  };
}
export type AdminUser = ReturnType<typeof toUser>;

export async function listUsers(db: Db, q: UserListQuery, now = nowMs()) {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q.q) {
    where.push("(LOWER(COALESCE(e.email,'')) LIKE ? OR u.id = ?)");
    binds.push(`%${q.q.toLowerCase()}%`, q.q);
  }
  if (q.status !== "all") {
    where.push("u.status = ?");
    binds.push(q.status);
  }
  const sql = `${USER_SELECT}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY u.created_at DESC`;
  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all<UserListRow>();
  // Plan filtering needs the effective tier (dates), so it runs here.
  let users = results.map((r) => toUser(r, now));
  if (q.plan !== "all") users = users.filter((u) => u.tier === q.plan);
  return {
    total: users.length,
    items: users.slice(q.offset, q.offset + q.limit),
  };
}

export async function userDetail(db: Db, userId: string, now = nowMs()) {
  const row = await db.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(userId).first<UserListRow>();
  if (!row) throw err("NOT_FOUND", "User not found.");
  const [generations, designs, ledger, plan, activity, payments] = await Promise.all([
    db
      .prepare("SELECT * FROM generation_log WHERE user_id = ? ORDER BY created_at DESC LIMIT 50")
      .bind(userId)
      .all<{
        id: string;
        surface: string;
        tier: string;
        model: string;
        designs_requested: number;
        designs_succeeded: number;
        est_cost_micros: number;
        duration_ms: number;
        created_at: number;
      }>(),
    db
      .prepare(
        "SELECT id, kind, category, style, created_at FROM studio_designs WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
      )
      .bind(userId)
      .all<{ id: string; kind: string; category: string; style: string; created_at: number }>(),
    db
      .prepare(
        "SELECT id, kind, amount, created_at, audit_ref FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
      )
      .bind(userId)
      .all<{
        id: string;
        kind: string;
        amount: number;
        created_at: number;
        audit_ref: string | null;
      }>(),
    getPlan(db, userId),
    db
      .prepare(
        "SELECT a.*, e.email AS actor_email FROM admin_audit_log a LEFT JOIN user_emails e ON e.user_id = a.actor_user_id WHERE a.resource_type = 'user' AND a.resource_id = ? ORDER BY a.created_at DESC LIMIT 50",
      )
      .bind(userId)
      .all<{
        id: string;
        action: string;
        actor_email: string | null;
        summary_json: string;
        created_at: number;
      }>(),
    db
      .prepare(
        "SELECT reference, item_name, amount_minor, currency, status, channel, paid_at, created_at FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
      )
      .bind(userId)
      .all<{
        reference: string;
        item_name: string;
        amount_minor: number;
        currency: string;
        status: string;
        channel: string | null;
        paid_at: number | null;
        created_at: number;
      }>(),
  ]);
  return {
    user: toUser(row, now),
    payments: payments.results.map((p) => ({
      reference: p.reference,
      item: p.item_name,
      amount: p.amount_minor / 100,
      currency: p.currency,
      status: p.status,
      channel: p.channel,
      createdAt: new Date(p.paid_at ?? p.created_at).toISOString(),
    })),
    planNote: plan?.note || null,
    generations: generations.results.map((g) => ({
      id: g.id,
      surface: g.surface,
      tier: g.tier,
      model: g.model,
      designsRequested: g.designs_requested,
      designsSucceeded: g.designs_succeeded,
      costUsd: g.est_cost_micros / 1_000_000,
      durationMs: g.duration_ms,
      createdAt: new Date(g.created_at).toISOString(),
    })),
    designs: designs.results.map((d) => ({
      id: d.id,
      kind: d.kind,
      category: d.category,
      style: d.style,
      createdAt: new Date(d.created_at).toISOString(),
    })),
    ledger: ledger.results.map((l) => ({
      id: l.id,
      kind: l.kind,
      amount: l.amount,
      auditRef: l.audit_ref,
      createdAt: new Date(l.created_at).toISOString(),
    })),
    activity: activity.results.map((a) => ({
      id: a.id,
      action: a.action,
      actorEmail: a.actor_email,
      summary: safeJson(a.summary_json),
      createdAt: new Date(a.created_at).toISOString(),
    })),
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function requireUser(db: Db, userId: string) {
  const row = await db
    .prepare("SELECT id, status FROM app_users WHERE id = ?")
    .bind(userId)
    .first<{ id: string; status: string }>();
  if (!row) throw err("NOT_FOUND", "User not found.");
  return row;
}

// ---- Plan ----

export const setPlanSchema = z
  .object({
    plan: z.enum(["free", "pro"]),
    status: z.enum(["active", "cancelled", "expired"]).default("active"),
    currentPeriodEnd: z.string().datetime({ offset: true }).nullable().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type SetPlanInput = z.infer<typeof setPlanSchema>;

export async function setUserPlan(db: Db, actor: StaffActor, userId: string, input: SetPlanInput) {
  await requireUser(db, userId);
  const now = nowMs();
  const before = await getPlan(db, userId);
  const periodEnd = input.currentPeriodEnd ? Date.parse(input.currentPeriodEnd) : null;
  await db
    .prepare(
      `INSERT INTO user_plans (user_id, plan, status, source, current_period_end, note, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, 'manual', ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET plan = excluded.plan, status = excluded.status, source = 'manual',
         current_period_end = excluded.current_period_end, note = excluded.note,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(userId, input.plan, input.status, periodEnd, input.note ?? "", actor.userId, now, now)
    .run();
  await audit(db, actor.userId, "user.plan", "user", userId, {
    from: before ? { plan: before.plan, status: before.status } : null,
    to: {
      plan: input.plan,
      status: input.status,
      currentPeriodEnd: input.currentPeriodEnd ?? null,
    },
    note: input.note ?? null,
  });
  return userDetail(db, userId);
}

// ---- Credits ----

export const adjustCreditsSchema = z
  .object({
    delta: z
      .number()
      .int()
      .min(-100_000)
      .max(100_000)
      .refine((n) => n !== 0, "Enter a non-zero amount."),
    reason: z.string().trim().min(3).max(300),
  })
  .strict();
export type AdjustCreditsInput = z.infer<typeof adjustCreditsSchema>;

export async function adjustCredits(
  db: Db,
  actor: StaffActor,
  userId: string,
  input: AdjustCreditsInput,
) {
  await requireUser(db, userId);
  const now = nowMs();
  const auditRef = newId("aud");
  const amount = Math.abs(input.delta);
  const account = await db
    .prepare("SELECT balance, reserved FROM credit_accounts WHERE user_id = ?")
    .bind(userId)
    .first<{ balance: number; reserved: number }>();
  if (!account) {
    if (input.delta < 0) throw err("INVALID_INPUT", "This user has no credits to remove.");
    await db
      .prepare(
        "INSERT INTO credit_accounts (user_id, balance, reserved, version, created_at, updated_at) VALUES (?, 0, 0, 1, ?, ?)",
      )
      .bind(userId, now, now)
      .run();
  } else if (input.delta < 0 && account.balance - account.reserved < amount) {
    throw err(
      "INVALID_INPUT",
      `Only ${account.balance - account.reserved} credits are available to remove.`,
    );
  }
  // The ledger's kind CHECK predates admin adjustments: grants are recorded as
  // pilot_grant and removals as debit, both tied to the audit row by audit_ref.
  await db.batch([
    db
      .prepare(
        input.delta > 0
          ? "UPDATE credit_accounts SET balance = balance + ?, version = version + 1, updated_at = ? WHERE user_id = ?"
          : "UPDATE credit_accounts SET balance = balance - ?, version = version + 1, updated_at = ? WHERE user_id = ? AND balance - reserved >= ?",
      )
      .bind(...(input.delta > 0 ? [amount, now, userId] : [amount, now, userId, amount])),
    db
      .prepare(
        "INSERT INTO credit_ledger (id, user_id, job_id, operation_key, kind, amount, created_at, audit_ref) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)",
      )
      .bind(
        newId("led"),
        userId,
        `admin:${auditRef}`,
        input.delta > 0 ? "pilot_grant" : "debit",
        amount,
        now,
        auditRef,
      ),
    db
      .prepare(
        "INSERT INTO admin_audit_log (id, actor_user_id, action, resource_type, resource_id, revision_id, request_id, summary_json, created_at) VALUES (?, ?, ?, 'user', ?, NULL, NULL, ?, ?)",
      )
      .bind(
        auditRef,
        actor.userId,
        input.delta > 0 ? "user.credits.grant" : "user.credits.remove",
        userId,
        JSON.stringify({ amount, reason: input.reason }),
        now,
      ),
  ]);
  return userDetail(db, userId);
}

// ---- Status ----

export const setStatusSchema = z
  .object({
    status: z.enum(["active", "disabled"]),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export async function setUserStatus(
  db: Db,
  actor: StaffActor,
  userId: string,
  input: z.infer<typeof setStatusSchema>,
) {
  const user = await requireUser(db, userId);
  if (userId === actor.userId) throw err("FORBIDDEN", "You can't change your own account status.");
  if (user.status === "deletion_pending")
    throw err("INVALID_INPUT", "This account is pending deletion.");
  if (user.status !== input.status) {
    await db
      .prepare("UPDATE app_users SET status = ?, updated_at = ? WHERE id = ?")
      .bind(input.status, nowMs(), userId)
      .run();
    await audit(
      db,
      actor.userId,
      input.status === "disabled" ? "user.disable" : "user.enable",
      "user",
      userId,
      { reason: input.reason ?? null },
    );
  }
  return userDetail(db, userId);
}

// ---- Settings ----

export async function adminSettings(db: Db) {
  const [generation, pricing] = await Promise.all([
    getGenerationSettings(db),
    getPricingSettings(db),
  ]);
  return {
    generation,
    pricing,
    defaults: { generation: DEFAULT_GENERATION_SETTINGS, pricing: DEFAULT_PRICING },
    models: Object.entries(IMAGE_MODEL_CATALOGUE).map(([id, m]) => ({
      id,
      label: m.label,
      costPerDesignUsd: m.costPerDesignUsd,
    })),
  };
}

export const updateSettingsSchema = z
  .object({
    generation: generationSettingsSchema.optional(),
    pricing: pricingSettingsSchema.optional(),
  })
  .strict()
  .refine((v) => v.generation || v.pricing, "Nothing to save.");

export async function updateSettings(
  db: Db,
  actor: StaffActor,
  input: z.infer<typeof updateSettingsSchema>,
) {
  const statements = [];
  if (input.generation)
    statements.push(settingStatement(db, "generation", input.generation, actor.userId));
  if (input.pricing) statements.push(settingStatement(db, "pricing", input.pricing, actor.userId));
  await db.batch(statements);
  await audit(db, actor.userId, "settings.update", "app_settings", Object.keys(input).join(","), {
    ...input,
  });
  return adminSettings(db);
}

// ---- OpenRouter usage ----

export interface ProviderUsage {
  usageUsd: number;
  usageDailyUsd: number | null;
  usageMonthlyUsd: number | null;
  limitUsd: number | null;
  limitRemainingUsd: number | null;
}

export function createOpenRouterUsageReader(
  resolveKey: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
): () => Promise<ProviderUsage> {
  return async () => {
    const key = await resolveKey();
    if (!key) throw err("FEATURE_UNAVAILABLE", "OpenRouter is not configured.");
    let response: Response;
    try {
      response = await fetchFn("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw err("PROVIDER_UNAVAILABLE", "OpenRouter could not be reached.");
    }
    if (!response.ok) throw err("PROVIDER_UNAVAILABLE", `OpenRouter answered ${response.status}.`);
    const body = (await response.json().catch(() => null)) as {
      data?: Record<string, unknown>;
    } | null;
    const d = body?.data ?? {};
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    return {
      usageUsd: num(d["usage"]) ?? 0,
      usageDailyUsd: num(d["usage_daily"]),
      usageMonthlyUsd: num(d["usage_monthly"]),
      limitUsd: num(d["limit"]),
      limitRemainingUsd: num(d["limit_remaining"]),
    };
  };
}
