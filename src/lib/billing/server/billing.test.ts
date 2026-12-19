import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/tailor/server/db";
import { createTestDb, seedUser } from "@/lib/events/server/test-db";
import { DEFAULT_PRICING, effectiveTier, settingStatement } from "@/lib/admin/server/platform";
import {
  claimGeneration,
  confirmPayment,
  fulfilPayment,
  getUsage,
  settleGeneration,
  startCheckout,
} from "./billing";
import { createPaystackClient, type PaystackClient, type PaystackVerified } from "./paystack";
import { createBillingHandlers } from "./http";

let db: Db;
let close: () => Promise<void>;
let userId: string;

beforeEach(async () => {
  const handle = await createTestDb();
  db = handle.db;
  close = handle.close;
  userId = await seedUser(db, "buyer_sub", "buyer@example.com");
});
afterEach(async () => {
  await close();
});

async function credits() {
  const row = await db
    .prepare("SELECT balance, reserved FROM credit_accounts WHERE user_id = ?")
    .bind(userId)
    .first<{ balance: number; reserved: number }>();
  return row ?? { balance: 0, reserved: 0 };
}

async function grant(n: number) {
  await db
    .prepare("UPDATE credit_accounts SET balance = balance + ? WHERE user_id = ?")
    .bind(n, userId)
    .run();
}

async function openPurchases() {
  await settingStatement(
    db,
    "pricing",
    { ...DEFAULT_PRICING, purchasesEnabled: true },
    userId,
  ).run();
}

async function makePro() {
  await db
    .prepare(
      "INSERT INTO user_plans (user_id, plan, status, source, note, created_at, updated_at) VALUES (?, 'pro', 'active', 'manual', '', 1, 1)",
    )
    .bind(userId)
    .run();
}

describe("free allowance and credits", () => {
  it("gives three free generations, then charges a credit per design", async () => {
    for (let i = 0; i < 3; i++) {
      const c = await claimGeneration(db, userId, 2);
      expect(c.creditsHeld).toBe(0);
      await settleGeneration(db, c, 2);
    }
    expect((await getUsage(db, userId)).freeGenerationsLeft).toBe(0);
    await expect(claimGeneration(db, userId, 2)).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });

    await grant(5);
    const paid = await claimGeneration(db, userId, 2);
    expect(paid.creditsHeld).toBe(2);
    expect(await credits()).toEqual({ balance: 5, reserved: 2 });
    // One design failed: only one credit is spent.
    expect(await settleGeneration(db, paid, 1)).toEqual({ creditsCharged: 1 });
    expect(await credits()).toEqual({ balance: 4, reserved: 0 });
  });

  it("does not use up a free generation when every design fails", async () => {
    const c = await claimGeneration(db, userId, 2);
    await settleGeneration(db, c, 0);
    expect((await getUsage(db, userId)).freeGenerationsLeft).toBe(3);
  });

  it("lets only one of several parallel requests take the last free generation", async () => {
    for (let i = 0; i < 2; i++) await settleGeneration(db, await claimGeneration(db, userId, 1), 1);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => claimGeneration(db, userId, 1)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("refuses more designs than the plan allows", async () => {
    await expect(claimGeneration(db, userId, 3)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("Pro allowance", () => {
  it("uses the monthly allowance, then 4 credits per extra design", async () => {
    await makePro();
    await settingStatement(
      db,
      "pricing",
      { ...DEFAULT_PRICING, proMonthlyDesigns: 4 },
      userId,
    ).run();
    const first = await claimGeneration(db, userId, 3);
    expect(first).toMatchObject({ tier: "pro", included: 3, creditsHeld: 0 });
    await settleGeneration(db, first, 3);

    await grant(20);
    const second = await claimGeneration(db, userId, 3);
    expect(second).toMatchObject({ included: 1, creditsHeld: 8 });
    await settleGeneration(db, second, 3);
    expect(await credits()).toEqual({ balance: 12, reserved: 0 });
    expect((await getUsage(db, userId)).proDesignsLeft).toBe(0);
  });
});

describe("payments", () => {
  const verified = (reference: string, over: Partial<PaystackVerified> = {}): PaystackVerified => ({
    reference,
    status: "success",
    amountMinor: 1500,
    currency: "GHS",
    channel: "mobile_money",
    id: "123",
    ...over,
  });

  function fakePaystack(over: Partial<PaystackVerified> = {}): PaystackClient & { urls: string[] } {
    const urls: string[] = [];
    return {
      urls,
      async initialize(input) {
        urls.push(input.callbackUrl);
        return { authorizationUrl: `https://checkout.paystack.com/${input.reference}` };
      },
      async verify(reference) {
        return verified(reference, over);
      },
      async verifySignature() {
        return true;
      },
    };
  }

  it("keeps checkout closed until purchases are turned on", async () => {
    await expect(
      startCheckout(db, fakePaystack(), {
        userId,
        email: "buyer@example.com",
        key: "pack:starter",
        callbackUrl: "https://fashley.example/billing",
      }),
    ).rejects.toMatchObject({ code: "FEATURE_UNAVAILABLE" });
  });

  it("credits a pack once, however many times it is confirmed", async () => {
    await openPurchases();
    const paystack = fakePaystack();
    const { reference, url } = await startCheckout(db, paystack, {
      userId,
      email: "buyer@example.com",
      key: "pack:starter",
      callbackUrl: "https://fashley.example/billing",
    });
    expect(url).toMatch(/^https:\/\/checkout\.paystack\.com\//);
    // Browser return, webhook and a webhook retry, one after another (the
    // SQLite test adapter cannot run transactions concurrently; D1 queues them).
    const results = [];
    for (const owner of [userId, undefined, userId])
      results.push(await confirmPayment(db, paystack, reference, owner));
    expect(results.every((r) => r.state === "paid")).toBe(true);
    expect(results.filter((r) => r.state === "paid" && r.newlyPaid)).toHaveLength(1);
    expect((await credits()).balance).toBe(25);
    const ledger = await db
      .prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE operation_key = ?")
      .bind(`paystack:${reference}`)
      .first<{ n: number }>();
    expect(ledger?.n).toBe(1);
  });

  it("rejects a payment whose amount does not match", async () => {
    await openPurchases();
    const { reference } = await startCheckout(db, fakePaystack(), {
      userId,
      email: "buyer@example.com",
      key: "pack:starter",
      callbackUrl: "https://fashley.example/billing",
    });
    const result = await fulfilPayment(db, verified(reference, { amountMinor: 100 }));
    expect(result.state).toBe("failed");
    expect((await credits()).balance).toBe(0);
  });

  it("turns on Pro for 30 days and a second month extends it", async () => {
    await openPurchases();
    const paystack = fakePaystack({ amountMinor: 9900 });
    const start = Date.now();
    for (let i = 0; i < 2; i++) {
      const { reference } = await startCheckout(db, paystack, {
        userId,
        email: "buyer@example.com",
        key: "pro_monthly",
        callbackUrl: "https://fashley.example/billing",
      });
      await confirmPayment(db, paystack, reference, userId);
    }
    expect(await effectiveTier(db, userId)).toBe("pro");
    const plan = await db
      .prepare("SELECT current_period_end, source FROM user_plans WHERE user_id = ?")
      .bind(userId)
      .first<{ current_period_end: number; source: string }>();
    expect(plan?.source).toBe("paystack");
    const days = (plan!.current_period_end - start) / 86_400_000;
    expect(days).toBeGreaterThan(59.9);
    expect(days).toBeLessThan(60.1);
  });

  it("does not let another user confirm someone else's payment", async () => {
    await openPurchases();
    const paystack = fakePaystack();
    const { reference } = await startCheckout(db, paystack, {
      userId,
      email: "buyer@example.com",
      key: "pack:starter",
      callbackUrl: "https://fashley.example/billing",
    });
    const other = await seedUser(db, "other_sub", "other@example.com");
    await expect(confirmPayment(db, paystack, reference, other)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("webhook", () => {
  async function sign(body: string, key: string) {
    const k = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-512" },
      false,
      ["sign"],
    );
    return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  it("accepts Paystack's signature and rejects anything else", async () => {
    const paystack = createPaystackClient(async () => "sk_test_example");
    const handlers = createBillingHandlers({ db, paystack });
    const body = JSON.stringify({ event: "transfer.success", data: { reference: "x" } });
    const good = await handlers.webhook(
      new Request("https://fashley.example/api/paystack/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body, "sk_test_example") },
        body,
      }),
    );
    expect(good.status).toBe(200);
    const bad = await handlers.webhook(
      new Request("https://fashley.example/api/paystack/webhook", {
        method: "POST",
        headers: { "x-paystack-signature": await sign(body, "wrong") },
        body,
      }),
    );
    expect(bad.status).toBe(401);
  });
});
