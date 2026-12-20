import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/tailor/server/db";
import { createTestDb, seedUser } from "@/lib/events/server/test-db";
import { InMemoryMediaStore } from "@/lib/tailor/server/media";
import {
  createReference,
  createReferenceSchema,
  deleteReference,
  listReferences,
  pickReferences,
  updateReference,
} from "./styles";

let db: Db;
let close: () => Promise<void>;
let media: InMemoryMediaStore;
let actor: { userId: string; role: "platform_admin" };
const PNG = "data:image/png;base64,iVBORw0KGgo=";

beforeEach(async () => {
  const handle = await createTestDb();
  db = handle.db;
  close = handle.close;
  media = new InMemoryMediaStore();
  actor = { userId: await seedUser(db, "admin_sub", "admin@example.com"), role: "platform_admin" };
});
afterEach(async () => close());

function input(over: Record<string, unknown> = {}) {
  return createReferenceSchema.parse({
    kind: "outfits",
    category: "Dress",
    style: "Elegant",
    label: "Corset gown",
    imageDataUrl: PNG,
    thumbDataUrl: PNG,
    ...over,
  });
}

describe("style library", () => {
  it("stores the image privately and lists it", async () => {
    const ref = await createReference(db, media, actor, input());
    expect(ref.active).toBe(true);
    expect(media.objects.has(`style-library/${ref.id}`)).toBe(true);
    expect((await listReferences(db)).map((r) => r.id)).toEqual([ref.id]);
  });

  it("rejects categories and styles that are not in the studio", async () => {
    await expect(createReference(db, media, actor, input({ category: "Cape" }))).rejects.toThrow();
    await expect(createReference(db, media, actor, input({ style: "Goth" }))).rejects.toThrow();
    expect(() => input({ imageDataUrl: "data:text/html;base64,PGI+" })).toThrow();
  });

  it("rejects bytes that are not an image", async () => {
    await expect(
      createReference(db, media, actor, input({ imageDataUrl: "data:image/png;base64,aGVsbG8=" })),
    ).rejects.toThrow();
  });

  it("picks matching active references, preferring the chosen style", async () => {
    const elegant = await createReference(db, media, actor, input());
    const romantic = await createReference(db, media, actor, input({ style: "Romantic" }));
    await createReference(db, media, actor, input({ category: "Jumpsuit" }));
    const prefs = { kind: "outfits", category: "Dress", style: "Elegant" };
    const [first] = await pickReferences(db, media, prefs, 1);
    expect(first!.id).toBe(elegant.id);
    expect(first!.dataUrl).toMatch(/^data:image\/png;base64,/);
    await updateReference(db, actor, elegant.id, { active: false });
    const picked = await pickReferences(db, media, prefs, 3);
    expect(picked.map((p) => p.id)).toEqual([romantic.id]);
  });

  it("deletes the row and the stored image", async () => {
    const ref = await createReference(db, media, actor, input());
    await deleteReference(db, media, actor, ref.id);
    expect(await listReferences(db)).toEqual([]);
    expect(media.objects.size).toBe(0);
  });

  it("never fails a generation when an image is missing", async () => {
    const ref = await createReference(db, media, actor, input());
    media.objects.clear();
    expect(
      await pickReferences(db, media, { kind: "outfits", category: "Dress", style: "Elegant" }, 2),
    ).toEqual([]);
    expect(ref.id).toBeTruthy();
  });
});
