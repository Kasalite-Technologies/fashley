import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/tailor/server/db";
import { createTestDb, seedUser } from "@/lib/events/server/test-db";
import { createEventsHandlers } from "@/lib/events/server/http";
import {
  adjustCredits,
  adminOverview,
  createOpenRouterUsageReader,
  listUsers,
  setUserPlan,
  setUserStatus,
  updateSettings,
  userDetail,
} from "./admin";
import {
  DEFAULT_GENERATION_SETTINGS,
  DEFAULT_PRICING,
  effectiveTier,
  getGenerationSettings,
  recordGeneration,
  tierFromPlan,
} from "./platform";

let db: Db;
let close: () => Promise<void>;
let adminId: string;
let userId: string;
const actor = () => ({ userId: adminId, role: "platform_admin" as const });

beforeEach(async () => {
  const handle = await createTestDb();
  db = handle.db;
  close = handle.close;
  adminId = await seedUser(db, "admin_sub", "admin@example.com");
  userId = await seedUser(db, "user_sub", "ama@example.com");
  await db
    .prepare(
      "INSERT INTO platform_role_grants (id, user_id, role, granted_by, created_at) VALUES ('rol_1', ?, 'platform_admin', NULL, 1)",
    )
    .bind(adminId)
    .run();
});
afterEach(async () => {
  await close();
});

describe("plans", () => {
  it("derives the tier from status and period end", () => {
    const now = 1_000_000;
    expect(tierFromPlan(null, now)).toBe("free");
    expect(tierFromPlan({ plan: "pro", status: "active", current_period_end: null }, now)).toBe(
      "pro",
    );
    expect(tierFromPlan({ plan: "pro", status: "active", current_period_end: now - 1 }, now)).toBe(
      "free",
    );
    expect(
      tierFromPlan({ plan: "pro", status: "cancelled", current_period_end: now + 1 }, now),
    ).toBe("pro");
    expect(tierFromPlan({ plan: "pro", status: "cancelled", current_period_end: null }, now)).toBe(
      "free",
    );
    expect(tierFromPlan({ plan: "pro", status: "expired", current_period_end: now + 1 }, now)).toBe(
      "free",
    );
  });

  it("sets a plan, makes the user Pro and audits the change", async () => {
    expect(await effectiveTier(db, userId)).toBe("free");
    const detail = await setUserPlan(db, actor(), userId, {
      plan: "pro",
      status: "active",
      note: "Paid by MoMo",
    });
    expect(detail.user.tier).toBe("pro");
    expect(detail.planNote).toBe("Paid by MoMo");
    expect(await effectiveTier(db, userId)).toBe("pro");
    expect(detail.activity[0]).toMatchObject({
      action: "user.plan",
      actorEmail: "admin@example.com",
    });

    const back = await setUserPlan(db, actor(), userId, { plan: "free", status: "active" });
    expect(back.user.tier).toBe("free");
  });
});

describe("credits", () => {
  it("grants and removes credits with ledger and audit rows", async () => {
    const granted = await adjustCredits(db, actor(), userId, { delta: 25, reason: "Pilot" });
    expect(granted.user.credits.available).toBe(25);
    expect(granted.ledger[0]).toMatchObject({ kind: "pilot_grant", amount: 25 });
    expect(granted.ledger[0]?.auditRef).toMatch(/^aud_/);

    const removed = await adjustCredits(db, actor(), userId, { delta: -10, reason: "Mistake" });
    expect(removed.user.credits.available).toBe(15);
    expect(removed.ledger[0]).toMatchObject({ kind: "debit", amount: 10 });
    expect(removed.activity.map((a) => a.action)).toEqual([
      "user.credits.remove",
      "user.credits.grant",
    ]);
  });

  it("refuses to remove more than is available and changes nothing", async () => {
    await adjustCredits(db, actor(), userId, { delta: 5, reason: "Pilot" });
    await expect(
      adjustCredits(db, actor(), userId, { delta: -6, reason: "Too many" }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const detail = await userDetail(db, userId);
    expect(detail.user.credits.available).toBe(5);
    expect(detail.ledger).toHaveLength(1);
  });
});

describe("status", () => {
  it("disables and enables a user, but never the acting admin", async () => {
    const off = await setUserStatus(db, actor(), userId, { status: "disabled" });
    expect(off.user.status).toBe("disabled");
    const on = await setUserStatus(db, actor(), userId, { status: "active" });
    expect(on.user.status).toBe("active");
    await expect(setUserStatus(db, actor(), adminId, { status: "disabled" })).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
  });
});

describe("users and analytics", () => {
  it("lists, searches and filters users by effective plan", async () => {
    await setUserPlan(db, actor(), userId, { plan: "pro", status: "active" });
    const all = await listUsers(db, { plan: "all", status: "all", limit: 25, offset: 0 });
    expect(all.total).toBe(2);
    const pro = await listUsers(db, { plan: "pro", status: "all", limit: 25, offset: 0 });
    expect(pro.items.map((u) => u.email)).toEqual(["ama@example.com"]);
    const found = await listUsers(db, {
      q: "AMA@",
      plan: "all",
      status: "all",
      limit: 25,
      offset: 0,
    });
    expect(found.items).toHaveLength(1);
  });

  it("summarises generations, cost and daily series", async () => {
    await recordGeneration(db, {
      userId,
      surface: "studio",
      tier: "free",
      model: "meta/muse-image-2",
      designsRequested: 2,
      designsSucceeded: 1,
      durationMs: 9000,
    });
    await recordGeneration(db, {
      userId: adminId,
      surface: "studio",
      tier: "pro",
      model: "google/gemini-nano-banana-3",
      designsRequested: 3,
      designsSucceeded: 3,
      durationMs: 20000,
    });
    const o = await adminOverview(db, { days: 30 });
    expect(o.kpis.users).toBe(2);
    expect(o.kpis.generations).toBe(2);
    expect(o.kpis.designsRequested).toBe(5);
    expect(o.kpis.designsDelivered).toBe(4);
    expect(o.kpis.failureRate).toBeCloseTo(0.2);
    // 1 x 0.010 + 3 x 0.039, billed on delivered designs only.
    expect(o.kpis.estimatedCostUsd).toBeCloseTo(0.127);
    expect(o.kpis.activeUsers7d).toBe(2);
    expect(o.byTier).toEqual({ free: 1, pro: 1 });
    expect(o.daily).toHaveLength(30);
    expect(o.daily.at(-1)).toMatchObject({ signups: 2, generations: 2, designs: 4 });
    expect(o.byModel[0]).toMatchObject({ model: "google/gemini-nano-banana-3", designs: 3 });
  });

  it("ignores a replayed generation record with the same id", async () => {
    const rec = {
      id: "gen_job_1_1",
      userId,
      surface: "tailor" as const,
      tier: "free" as const,
      model: "meta/muse-image-2" as const,
      designsRequested: 2,
      designsSucceeded: 2,
      durationMs: 1,
    };
    await recordGeneration(db, rec);
    await recordGeneration(db, rec);
    expect((await adminOverview(db, { days: 7 })).kpis.generations).toBe(1);
  });
});

describe("settings", () => {
  it("falls back to defaults, then stores validated settings", async () => {
    expect(await getGenerationSettings(db)).toEqual(DEFAULT_GENERATION_SETTINGS);
    await updateSettings(db, actor(), {
      generation: {
        free: { model: "black-forest-labs/flux-3-image-klein", maxDesigns: 1 },
        pro: { model: "google/gemini-nano-banana-3", maxDesigns: 3 },
      },
      pricing: { ...DEFAULT_PRICING, proMonthlyPrice: 120 },
    });
    const s = await getGenerationSettings(db);
    expect(s.free).toEqual({ model: "black-forest-labs/flux-3-image-klein", maxDesigns: 1 });
  });
});

describe("http", () => {
  const verifierFor = (subject: string, email: string) => async () => ({
    subject,
    displayName: subject,
    email,
    emailVerified: true,
  });

  it("serves platform endpoints to platform admins only", async () => {
    const asUser = createEventsHandlers({
      db,
      verifier: verifierFor("user_sub", "ama@example.com"),
    });
    const denied = await asUser.platformOverview(
      new Request("https://fashley.example/api/admin/platform/overview"),
    );
    expect(denied.status).toBe(403);

    const asAdmin = createEventsHandlers({
      db,
      verifier: verifierFor("admin_sub", "admin@example.com"),
    });
    const ok = await asAdmin.platformUsers(
      new Request("https://fashley.example/api/admin/platform/users?plan=all"),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.total).toBe(2);

    const bad = await asAdmin.platformAdjustCredits(
      new Request(`https://fashley.example/api/admin/platform/users/${userId}/credits`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://fashley.example" },
        body: JSON.stringify({ delta: 0, reason: "x" }),
      }),
      userId,
    );
    expect(bad.status).toBe(400);

    const cross = await asAdmin.platformSetPlan(
      new Request(`https://fashley.example/api/admin/platform/users/${userId}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ plan: "pro" }),
      }),
      userId,
    );
    expect(cross.status).toBe(403);
  });
});

describe("OpenRouter usage", () => {
  it("reads key usage without exposing the key", async () => {
    let auth = "";
    const read = createOpenRouterUsageReader(async () => "test-key", (async (
      _url: string,
      init?: RequestInit,
    ) => {
      auth = new Headers(init?.headers).get("Authorization") ?? "";
      return new Response(
        JSON.stringify({
          data: { usage: 1.5, usage_monthly: 1.2, limit: 50, limit_remaining: 48.5 },
        }),
      );
    }) as typeof fetch);
    expect(await read()).toEqual({
      usageUsd: 1.5,
      usageDailyUsd: null,
      usageMonthlyUsd: 1.2,
      limitUsd: 50,
      limitRemainingUsd: 48.5,
    });
    expect(auth).toBe("Bearer test-key");
  });
});
