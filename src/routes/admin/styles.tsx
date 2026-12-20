import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { AdminGuard } from "@/components/admin/AdminGuard";
import { PlatformOnly } from "@/components/admin/PlatformBits";
import { styleApi, type StyleReference } from "@/lib/admin/client/api";
import { EventApiError } from "@/lib/events/client/api";
import { DESIGN_OPTIONS, type DesignKind } from "@/lib/design-options";
import { prepareFabric } from "@/lib/fabric";

export const Route = createFileRoute("/admin/styles")({
  head: () => ({
    meta: [{ title: "Style library · Fashley Admin" }, { name: "robots", content: "noindex" }],
  }),
  component: StylesPage,
});

const KINDS: { id: DesignKind; label: string }[] = [
  { id: "outfits", label: "Outfits" },
  { id: "shoes", label: "Shoes" },
  { id: "bags", label: "Bags" },
];

function failure(e: unknown) {
  return e instanceof EventApiError ? e.failure.message : "That could not be saved.";
}

async function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("This file could not be read."));
    reader.readAsDataURL(file);
  });
}

/** A 240px JPEG for the admin grid, kept inline with the row. */
async function thumbnail(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error("This file couldn't be read as an image."));
      i.src = url;
    });
    const scale = Math.min(1, 240 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function StylesPage() {
  return (
    <AdminGuard>
      {(role) =>
        role === "platform_admin" ? (
          <AdminFrame title="Style library">
            <div className="admin-page-title">
              <h1>Style library</h1>
            </div>
            <p className="admin-page-sub">
              Reference looks for the design studio. When a customer generates, active references
              that match their category (preferring their style) are sent to the image model next to
              their fabric. The model borrows the shape and construction only, never the colours or
              print. Upload only images you own or have permission to use.
            </p>
            <Library />
          </AdminFrame>
        ) : (
          <PlatformOnly />
        )
      }
    </AdminGuard>
  );
}

function Library() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ["admin-styles"], queryFn: () => styleApi.list() });
  const [filter, setFilter] = useState<DesignKind | "all">("all");
  const refs = useMemo(
    () => (list.data ?? []).filter((r) => filter === "all" || r.kind === filter),
    [list.data, filter],
  );
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-styles"] });

  return (
    <>
      <Uploader onDone={refresh} />
      <div className="admin-toolbar mt-6">
        <h2 className="admin-h2 mr-auto">References</h2>
        <select
          className="admin-search"
          aria-label="Filter by product"
          value={filter}
          onChange={(e) => setFilter(e.target.value as DesignKind | "all")}
        >
          <option value="all">All products</option>
          {KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      {list.isPending ? (
        <p className="admin-empty" role="status">
          Loading the library…
        </p>
      ) : list.isError ? (
        <div className="admin-empty">
          <p>{failure(list.error)}</p>
          <button className="admin-button mt-3" onClick={() => void list.refetch()}>
            Try again
          </button>
        </div>
      ) : refs.length === 0 ? (
        <p className="admin-empty">
          No references yet. Until you add some, the studio designs from the fabric and its own
          design plan alone.
        </p>
      ) : (
        <ul className="style-grid">
          {refs.map((r) => (
            <ReferenceCard key={r.id} reference={r} onChange={refresh} />
          ))}
        </ul>
      )}
    </>
  );
}

function Uploader({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<DesignKind>("outfits");
  const options = DESIGN_OPTIONS[kind];
  const [category, setCategory] = useState(options.categories[0] ?? "");
  const [style, setStyle] = useState("");
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  function changeKind(next: DesignKind) {
    setKind(next);
    setCategory(DESIGN_OPTIONS[next].categories[0] ?? "");
    setStyle("");
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    try {
      const prepared = await prepareFabric(file);
      await styleApi.create({
        kind,
        category,
        style: style || null,
        label,
        imageDataUrl: await fileToDataUrl(prepared.file),
        thumbDataUrl: await thumbnail(prepared.file),
      });
      URL.revokeObjectURL(prepared.previewUrl);
      toast.success("Reference added");
      setFile(null);
      setLabel("");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error && !(e instanceof EventApiError) ? e.message : failure(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="style-upload" aria-labelledby="style-upload">
      <h2 id="style-upload" className="admin-h2">
        Add a reference
      </h2>
      <div className="style-form">
        <label>
          <span>Product</span>
          <select
            className="admin-search"
            value={kind}
            onChange={(e) => changeKind(e.target.value as DesignKind)}
          >
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Category</span>
          <select
            className="admin-search"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {options.categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Style</span>
          <select className="admin-search" value={style} onChange={(e) => setStyle(e.target.value)}>
            <option value="">Any style</option>
            {options.styles.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Note (optional)</span>
          <input
            className="admin-search"
            value={label}
            maxLength={120}
            placeholder="e.g. corset bodice, high slit"
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          aria-label="Reference image"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <button type="button" className="admin-button" onClick={() => input.current?.click()}>
          {file ? "Change image" : "Choose image"}
        </button>
        {file ? <span className="text-sm">{file.name}</span> : null}
        <button
          type="button"
          className="admin-button"
          data-variant="primary"
          disabled={!file || busy}
          onClick={() => void upload()}
        >
          {busy ? "Uploading…" : "Add to library"}
        </button>
      </div>
    </section>
  );
}

function ReferenceCard({
  reference: r,
  onChange,
}: {
  reference: StyleReference;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      onChange();
    } catch (e) {
      toast.error(failure(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={`style-card${r.active ? "" : " is-off"}`}>
      <img src={r.thumbDataUrl} alt={r.label || `${r.category} reference`} />
      <div className="style-card-body">
        <p className="style-card-title">
          {r.category}
          {r.style ? ` · ${r.style}` : ""}
        </p>
        {r.label ? <p className="style-card-note">{r.label}</p> : null}
        <p className="style-card-note">
          {r.active ? "Active" : "Paused"} · used {r.uses} time{r.uses === 1 ? "" : "s"}
        </p>
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            className="admin-button"
            disabled={busy}
            onClick={() =>
              void act(
                () => styleApi.update(r.id, { active: !r.active }),
                r.active ? "Reference paused" : "Reference active",
              )
            }
          >
            {r.active ? "Pause" : "Use again"}
          </button>
          <button
            type="button"
            className="admin-button"
            data-variant="danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Delete this reference? This can't be undone."))
                void act(() => styleApi.remove(r.id), "Reference deleted");
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </li>
  );
}
