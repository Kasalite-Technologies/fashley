import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "./db";
import { createTestDb, seedUser } from "@/lib/events/server/test-db";
import { setTailorHttpDeps } from "./http";
import { createStudioHandlers } from "./studio";
import { UnconfiguredMetaAdapter } from "./config";

let db: Db;
let close: () => Promise<void>;
let userId: string;
const calls: { tier: string | undefined; model: string | undefined }[] = [];

class FakeImages extends UnconfiguredMetaAdapter {
  override generateConcept = async (input: unknown) => {
    const i = input as { tier?: string; model?: string };
    calls.push({ tier: i.tier, model: i.model });
    return { providerRequestId: null, modelId: i.model, imageBase64: "iVBORw0KGgo=" };
  };
}

beforeEach(async () => {
  const handle = await createTestDb();
  db = handle.db;
  close = handle.close;
  calls.length = 0;
  userId = await seedUser(db, "studio_sub", "studio@example.com");
  setTailorHttpDeps({
    db,
    meta: new FakeImages(),
    verifier: async () => ({
      subject: "studio_sub",
      displayName: "Studio",
      email: "studio@example.com",
      emailVerified: true,
    }),
  });
});
afterEach(async () => {
  setTailorHttpDeps(undefined);
  await close();
});

function generate(count: number) {
  return createStudioHandlers().generate(
    new Request("https://fashley.example/api/studio/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://fashley.example" },
      body: JSON.stringify({
        imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
        preferences: {
          kind: "outfits",
          category: "Dress",
          occasion: "",
          style: "Elegant",
          hardware: "None",
          notes: "",
        },
        count,
      }),
    }),
  );
}

async function logged() {
  return (
    await db
      .prepare("SELECT tier, model, designs_requested, designs_succeeded FROM generation_log")
      .all<{ tier: string; model: string; designs_requested: number; designs_succeeded: number }>()
  ).results;
}

describe("studio generation by plan", () => {
  it("caps free accounts at two designs on the free model and logs the run", async () => {
    expect((await generate(3)).status).toBe(400);
    const ok = await generate(2);
    expect(ok.status).toBe(200);
    await ok.text();
    expect(calls).toEqual([
      { tier: "free", model: "meta/muse-image-2" },
      { tier: "free", model: "meta/muse-image-2" },
    ]);
    expect(await logged()).toEqual([
      { tier: "free", model: "meta/muse-image-2", designs_requested: 2, designs_succeeded: 2 },
    ]);
  });

  it("gives Pro accounts three designs on the Pro model", async () => {
    await db
      .prepare(
        "INSERT INTO user_plans (user_id, plan, status, source, note, created_at, updated_at) VALUES (?, 'pro', 'active', 'manual', '', 1, 1)",
      )
      .bind(userId)
      .run();
    const ok = await generate(3);
    expect(ok.status).toBe(200);
    await ok.text();
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.tier === "pro" && c.model === "google/gemini-nano-banana-3")).toBe(
      true,
    );
    expect((await generate(4)).status).toBe(400);
  });

  it("follows admin generation settings", async () => {
    await db
      .prepare(
        "INSERT INTO app_settings (key, value_json, updated_by, updated_at) VALUES ('generation', ?, NULL, 1)",
      )
      .bind(
        JSON.stringify({
          free: { model: "black-forest-labs/flux-3-image-klein", maxDesigns: 1 },
          pro: { model: "google/gemini-nano-banana-3", maxDesigns: 3 },
        }),
      )
      .run();
    expect((await generate(2)).status).toBe(400);
    const ok = await generate(1);
    await ok.text();
    expect(calls).toEqual([{ tier: "free", model: "black-forest-labs/flux-3-image-klein" }]);
  });
});
