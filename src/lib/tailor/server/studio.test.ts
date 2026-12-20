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
const sent: { prompt: string; refs: string[] }[] = [];

class FakeImages extends UnconfiguredMetaAdapter {
  override generateConcept = async (input: unknown) => {
    const i = input as { tier?: string; model?: string };
    calls.push({ tier: i.tier, model: i.model });
    const r = input as { prompt: string; referenceDataUrls?: string[] };
    sent.push({ prompt: r.prompt, refs: r.referenceDataUrls ?? [] });
    return { providerRequestId: null, modelId: i.model, imageBase64: "iVBORw0KGgo=" };
  };
}

beforeEach(async () => {
  const handle = await createTestDb();
  db = handle.db;
  close = handle.close;
  calls.length = 0;
  sent.length = 0;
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

function generate(count: number, extra: Record<string, unknown> = {}) {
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
        ...extra,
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

describe("studio prompt plan and references", () => {
  const verifier = async () => ({
    subject: "studio_sub",
    displayName: "Studio",
    email: "studio@example.com",
    emailVerified: true,
  });

  it("uses the planner's designs, one per option", async () => {
    const seen: unknown[] = [];
    setTailorHttpDeps({
      db,
      meta: new FakeImages(),
      verifier,
      planner: async (input) => {
        seen.push(input);
        return {
          fabric: "kente strip weave in gold and green",
          source: "planner",
          designs: ["Kaba and slit", "Corset mermaid"].map((name) => ({
            name,
            garment: `${name} garment`,
            details: "piping",
            styling: "gele",
            pose: "standing",
            setting: "studio",
          })),
        };
      },
    });
    const res = await generate(2);
    expect(res.status).toBe(200);
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      lines
        .filter((l) => l.imageBase64)
        .map((l) => l.name)
        .sort(),
    ).toEqual(["Corset mermaid", "Kaba and slit"]);
    expect(seen).toHaveLength(1);
    expect(sent.map((s) => s.prompt).every((p) => p.includes("kente strip weave"))).toBe(true);
    expect(new Set(sent.map((s) => s.prompt)).size).toBe(2);
  });

  it("falls back to distinct grid designs when the planner fails", async () => {
    setTailorHttpDeps({
      db,
      meta: new FakeImages(),
      verifier,
      planner: async () => {
        throw new Error("timeout");
      },
    });
    const res = await generate(2);
    await res.text();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.prompt).not.toBe(sent[1]!.prompt);
  });

  it("sends a matching style-library reference with the fabric", async () => {
    const { InMemoryMediaStore } = await import("./media");
    const media = new InMemoryMediaStore();
    await media.putPrivate("style-library/sty_1", new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await db
      .prepare(
        "INSERT INTO style_references (id, kind, category, style, label, object_key, mime, bytes, thumb, active, uses, created_by, created_at) VALUES ('sty_1', 'outfits', 'Dress', 'Elegant', 'Corset gown', 'style-library/sty_1', 'image/png', 4, 'data:image/jpeg;base64,AA==', 1, 0, 'admin', 1)",
      )
      .run();
    setTailorHttpDeps({ db, media, meta: new FakeImages(), verifier });
    await (await generate(2)).text();
    expect(sent).toHaveLength(2);
    for (const s of sent) {
      expect(s.refs).toHaveLength(1);
      expect(s.refs[0]).toMatch(/^data:image\/png;base64,/);
      expect(s.prompt).toContain("is a style reference");
    }
    const row = await db
      .prepare("SELECT uses FROM style_references WHERE id = 'sty_1'")
      .first<{ uses: number }>();
    expect(row!.uses).toBe(1);
  });

  it("uses the customer's inspiration photo instead of the library", async () => {
    const inspiration = "data:image/jpeg;base64,/9j/AA==";
    await (await generate(1, { inspirationDataUrl: inspiration })).text();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.refs).toEqual([inspiration]);
    expect(sent[0]!.prompt).toContain("inspiration photo");
  });
});
