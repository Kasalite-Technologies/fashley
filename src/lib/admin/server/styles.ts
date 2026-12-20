import { z } from "zod";
import type { Db } from "@/lib/tailor/server/db";
import type { MediaStore } from "@/lib/tailor/server/config";
import { err, newId, notFound } from "@/lib/tailor/server/errors";
import { nowMs } from "@/lib/tailor/server/util";
import { sniffMime } from "@/lib/tailor/server/media";
import { bytesToDataUrl } from "@/lib/tailor/server/meta";
import { audit, type StaffActor } from "@/lib/events/server/authorization";
import { DESIGN_OPTIONS, type DesignKind } from "@/lib/design-options";

/* Style library: reference looks an admin curates for the studio.
 *
 * Each reference is tagged with a product kind and category (and optionally
 * a style). When a customer generates, matching active references are sent
 * to the image model as shape references next to their fabric, one per
 * option, so the options borrow real silhouettes the studio has chosen.
 * Only upload images you own or have rights to use. */

/** Library images are resized in the browser; this is a backstop. */
export const MAX_REFERENCE_BYTES = 3_000_000;
const MAX_THUMB_CHARS = 120_000;

const dataUrl = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/);

export const createReferenceSchema = z
  .object({
    kind: z.enum(["outfits", "shoes", "bags"]),
    category: z.string().min(1).max(50),
    style: z.string().min(1).max(50).nullable(),
    label: z.string().max(120).default(""),
    imageDataUrl: dataUrl(Math.ceil(MAX_REFERENCE_BYTES * 1.4)),
    thumbDataUrl: dataUrl(MAX_THUMB_CHARS),
  })
  .strict();
export type CreateReferenceInput = z.input<typeof createReferenceSchema>;

export const updateReferenceSchema = z
  .object({ active: z.boolean().optional(), label: z.string().max(120).optional() })
  .strict();

interface ReferenceRow {
  id: string;
  kind: DesignKind;
  category: string;
  style: string | null;
  label: string;
  object_key: string;
  mime: string;
  bytes: number;
  thumb: string;
  active: number;
  uses: number;
  created_at: number;
}

export interface StyleReference {
  id: string;
  kind: DesignKind;
  category: string;
  style: string | null;
  label: string;
  thumbDataUrl: string;
  active: boolean;
  uses: number;
  createdAt: string;
}

function toReference(r: ReferenceRow): StyleReference {
  return {
    id: r.id,
    kind: r.kind,
    category: r.category,
    style: r.style,
    label: r.label,
    thumbDataUrl: r.thumb,
    active: r.active === 1,
    uses: r.uses,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function listReferences(db: Db): Promise<StyleReference[]> {
  const { results } = await db
    .prepare("SELECT * FROM style_references ORDER BY created_at DESC LIMIT 500")
    .all<ReferenceRow>();
  return results.map(toReference);
}

export async function createReference(
  db: Db,
  media: MediaStore,
  actor: StaffActor,
  input: z.output<typeof createReferenceSchema>,
): Promise<StyleReference> {
  const options = DESIGN_OPTIONS[input.kind];
  if (!options.categories.includes(input.category))
    throw err("INVALID_INPUT", "Choose a category from the list.");
  if (input.style !== null && !options.styles.includes(input.style))
    throw err("INVALID_INPUT", "Choose a style from the list.");
  const bytes = decodeBase64(input.imageDataUrl.slice(input.imageDataUrl.indexOf(",") + 1));
  if (bytes.length > MAX_REFERENCE_BYTES)
    throw err("INVALID_INPUT", "That image is too large. Use one under 3 MB.");
  const mime = sniffMime(bytes);
  if (!mime) throw err("INVALID_INPUT", "Upload a JPG, PNG or WebP image.");
  const id = newId("sty");
  const key = `style-library/${id}`;
  await media.putPrivate(key, bytes);
  try {
    await db
      .prepare(
        "INSERT INTO style_references (id, kind, category, style, label, object_key, mime, bytes, thumb, active, uses, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)",
      )
      .bind(
        id,
        input.kind,
        input.category,
        input.style,
        input.label.trim(),
        key,
        mime,
        bytes.length,
        input.thumbDataUrl,
        actor.userId,
        nowMs(),
      )
      .run();
  } catch (e) {
    await media.deletePrivate(key).catch(() => undefined);
    throw e;
  }
  await audit(db, actor.userId, "style.create", "style_reference", id, {
    kind: input.kind,
    category: input.category,
    style: input.style,
  });
  const row = await db
    .prepare("SELECT * FROM style_references WHERE id = ?")
    .bind(id)
    .first<ReferenceRow>();
  return toReference(row!);
}

export async function updateReference(
  db: Db,
  actor: StaffActor,
  id: string,
  input: z.output<typeof updateReferenceSchema>,
): Promise<StyleReference> {
  const row = await db
    .prepare("SELECT * FROM style_references WHERE id = ?")
    .bind(id)
    .first<ReferenceRow>();
  if (!row) throw notFound();
  await db
    .prepare("UPDATE style_references SET active = ?, label = ? WHERE id = ?")
    .bind(
      input.active === undefined ? row.active : input.active ? 1 : 0,
      input.label === undefined ? row.label : input.label.trim(),
      id,
    )
    .run();
  await audit(db, actor.userId, "style.update", "style_reference", id, input);
  const fresh = await db
    .prepare("SELECT * FROM style_references WHERE id = ?")
    .bind(id)
    .first<ReferenceRow>();
  return toReference(fresh!);
}

export async function deleteReference(
  db: Db,
  media: MediaStore,
  actor: StaffActor,
  id: string,
): Promise<{ deleted: true }> {
  const row = await db
    .prepare("SELECT * FROM style_references WHERE id = ?")
    .bind(id)
    .first<ReferenceRow>();
  if (!row) throw notFound();
  await db.prepare("DELETE FROM style_references WHERE id = ?").bind(id).run();
  await media.deletePrivate(row.object_key).catch(() => undefined);
  await audit(db, actor.userId, "style.delete", "style_reference", id, {
    kind: row.kind,
    category: row.category,
  });
  return { deleted: true };
}

export interface PickedReference {
  id: string;
  label: string;
  dataUrl: string;
}

/**
 * Up to `count` active references for this kind and category, preferring the
 * chosen style, in random order. A reference whose image cannot be read is
 * skipped; the generation never fails because of the library.
 */
export async function pickReferences(
  db: Db,
  media: MediaStore | undefined,
  prefs: { kind: string; category: string; style: string },
  count: number,
): Promise<PickedReference[]> {
  if (!media || count < 1) return [];
  try {
    const { results } = await db
      .prepare(
        "SELECT id, label, object_key, mime FROM style_references WHERE kind = ? AND category = ? AND active = 1 ORDER BY (style IS NOT NULL AND style = ?) DESC, (style IS NULL) DESC, RANDOM() LIMIT ?",
      )
      .bind(prefs.kind, prefs.category, prefs.style, count)
      .all<{ id: string; label: string; object_key: string; mime: string }>();
    const picked = await Promise.all(
      results.map(async (r) => {
        try {
          const bytes = await media.getPrivate(r.object_key);
          return { id: r.id, label: r.label, dataUrl: bytesToDataUrl(bytes, r.mime) };
        } catch {
          return null;
        }
      }),
    );
    const ok = picked.filter((p): p is PickedReference => p !== null);
    if (ok.length)
      await db
        .prepare(
          `UPDATE style_references SET uses = uses + 1 WHERE id IN (${ok.map(() => "?").join(", ")})`,
        )
        .bind(...ok.map((p) => p.id))
        .run()
        .catch(() => undefined);
    return ok;
  } catch {
    return [];
  }
}
