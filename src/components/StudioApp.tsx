import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/tanstack-react-start";
import { Camera, Download, Expand, ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { SiteHeader } from "@/components/SiteHeader";
import { StudioShell } from "@/components/StudioShell";
import { DesignPreview } from "@/components/DesignPreview";
import { ImageLightbox } from "@/components/ImageLightbox";
import { TailorSignInPanel, clerkConfigured } from "@/components/tailor/TailorClerk";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DESIGN_OPTIONS, HARDWARE, type DesignKind } from "@/lib/design-options";
import { prepareFabric, type FabricCheck } from "@/lib/fabric";
import { useBillingApi, type BillingSummary } from "@/lib/billing/client/api";

/** Generated images arrive as JPEG (Nano Banana) or PNG; read the type from the base64 magic bytes. */
function imageExtension(b64: string): "jpg" | "png" | "webp" {
  if (b64.startsWith("/9j/")) return "jpg";
  if (b64.startsWith("UklGR")) return "webp";
  return "png";
}
function toImageDataUrl(b64: string): string {
  const ext = imageExtension(b64);
  return `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${b64}`;
}

const OCCASIONS = ["Everyday", "Work", "Church", "Wedding", "Party", "Formal event"];
const KIND_ROUTES = {
  outfits: "/studio",
  shoes: "/shoe-design",
  bags: "/bag-design",
} as const satisfies Record<DesignKind, string>;

interface Preferences {
  kind: DesignKind;
  category: string;
  occasion: string;
  style: string;
  hardware: string;
  notes: string;
}

interface GeneratedImage {
  imageBase64: string;
  preferences: Preferences;
  /** The design's name from the server's plan, e.g. "Kaba and slit". */
  name?: string;
}

/* Pattern adapted from 21st.dev tag/toggle groups: the options are few
   (five to seven), so showing them as chips beats hiding them in a
   dropdown. One click instead of three, and the choice stays visible. */
function ChipGroup({
  id,
  label,
  values,
  value,
  onChange,
}: {
  id: string;
  label: string;
  values: readonly string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p id={id} className="text-sm font-medium">
        {label}
      </p>
      <div className="chip-group" role="group" aria-labelledby={id}>
        {values.map((v) => (
          <button
            key={v}
            type="button"
            className="chip"
            aria-pressed={value === v}
            onClick={() => onChange(v)}
          >
            {v}
          </button>
        ))}
      </div>
    </div>
  );
}

async function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("This file could not be read."));
    reader.readAsDataURL(file);
  });
}

function SignedOutStudio({ kind }: { kind: DesignKind }) {
  return (
    <>
      <DesignPreview
        kind={kind}
        cta={
          <Button asChild size="lg" className="mt-6">
            <Link to="/sign-in" search={{ redirectTo: KIND_ROUTES[kind], mode: "in" }}>
              Sign in to design
            </Link>
          </Button>
        }
      />
    </>
  );
}

/** What the next generation will use, in one short line under the button. */
function usageLine(s: BillingSummary | undefined, count: number) {
  if (!s) return "";
  const u = s.usage;
  if (u.tier === "free" && u.freeGenerationsLeft > 0)
    return `${u.freeGenerationsLeft} free generation${u.freeGenerationsLeft === 1 ? "" : "s"} left`;
  const included = u.tier === "pro" ? Math.min(count, u.proDesignsLeft) : 0;
  const cost = (count - included) * u.creditsPerDesign;
  if (cost === 0) return `Pro: ${u.proDesignsLeft} designs left this month`;
  return `Uses ${cost} credit${cost === 1 ? "" : "s"} · you have ${u.creditsAvailable}`;
}

function Studio({ kind }: { kind: DesignKind }) {
  const { getToken } = useAuth();
  const billingApi = useBillingApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const billing = useQuery({
    queryKey: ["billing"],
    queryFn: () => billingApi.summary(),
    retry: false,
  });
  const maxDesigns = billing.data?.usage.maxDesigns ?? 2;
  const options = DESIGN_OPTIONS[kind];
  const [fabric, setFabric] = useState<FabricCheck | null>(null);
  const [category, setCategory] = useState(options.categories[0] ?? "");
  const [style, setStyle] = useState(options.styles[0] ?? "");
  const [occasion, setOccasion] = useState(OCCASIONS[0] ?? "Everyday");
  const [hardware, setHardware] = useState("Gold");
  const [notes, setNotes] = useState("");
  // Optional look the customer likes: the server uses its shape, never its colours.
  const [inspiration, setInspiration] = useState<FabricCheck | null>(null);
  const inspirationInput = useRef<HTMLInputElement>(null);
  const [count, setCount] = useState(2);
  useEffect(() => {
    if (count > maxDesigns) setCount(maxDesigns);
  }, [count, maxDesigns]);
  const [results, setResults] = useState<GeneratedImage[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const [saved, setSaved] = useState<Record<number, boolean>>({});
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);

  async function authHeaders() {
    const token = await getToken();
    return {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraReady(false);
  }

  // Open the dialog first, then start the camera in the effect below once
  // its <video> has mounted. Requesting the stream before the dialog mounts
  // left the preview black: the one-shot attach could miss the element.
  // Where getUserMedia does not exist (insecure context, older browser),
  // fall back to the capture file input, which opens the camera app on phones.
  function openCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      cameraRef.current?.click();
      return;
    }
    setCameraReady(false);
    setCameraOpen(true);
  }

  useEffect(() => {
    if (!cameraOpen) return;
    let cancelled = false;
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }
      } catch {
        setCameraOpen(false);
        toast.error("Camera unavailable here. Opening the photo picker instead.");
        cameraRef.current?.click();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cameraOpen]);

  useEffect(() => () => stopCamera(), []);

  function capturePhoto() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) {
      toast.error("The camera is still starting. Wait for the preview, then try again.");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          toast.error("That photo could not be taken. Try again.");
          return;
        }
        setCameraOpen(false);
        stopCamera();
        void onFile(new File([blob], "fabric-photo.jpg", { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92,
    );
  }

  async function onFile(file?: File) {
    if (!file) return;
    try {
      setFabric(await prepareFabric(file));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "This file could not be read.");
    }
  }

  function onDrop(event: React.DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Drop an image file, such as a JPG or PNG photo.");
      return;
    }
    void onFile(file);
  }

  async function generate() {
    if (!fabric || running) return;
    setRunning(true);
    setResults([]);
    setLightboxIndex(null);
    setSaved({});
    try {
      const preferences: Preferences = { kind, category, occasion, style, hardware, notes };
      const imageDataUrl = await readAsDataUrl(fabric.file);
      const inspirationDataUrl = inspiration ? await readAsDataUrl(inspiration.file) : null;
      const res = await fetch("/api/studio/generate", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ imageDataUrl, preferences, count, inspirationDataUrl }),
      });
      if (!res.ok || !res.body) {
        const payload = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
        } | null;
        if (payload?.error?.code === "BUDGET_EXCEEDED") {
          toast.error(payload.error.message ?? "You're out of credits.", {
            action: { label: "Get credits", onClick: () => void navigate({ to: "/billing" }) },
          });
          return;
        }
        throw new Error(payload?.error?.message ?? "Generation failed. Please try again.");
      }
      // NDJSON stream: append each design as the provider finishes it, so
      // the first preview appears in seconds instead of after the slowest.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let received = 0;
      let streamError = "";
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        const parsed = JSON.parse(line) as {
          imageBase64?: string;
          name?: string;
          warnings?: string[];
          error?: { message?: string };
        };
        if (parsed.imageBase64) {
          received += 1;
          const image: GeneratedImage = { imageBase64: parsed.imageBase64, preferences };
          if (parsed.name) image.name = parsed.name;
          setResults((prev) => [...prev, image]);
        }
        for (const w of parsed.warnings ?? []) toast.warning(w);
        if (parsed.error?.message) streamError = parsed.error.message;
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
      }
      if (buffer.trim()) handleLine(buffer);
      if (!received) throw new Error(streamError || "Generation failed. Please try again.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Generation failed. Please try again.");
    } finally {
      setRunning(false);
      void queryClient.invalidateQueries({ queryKey: ["billing"] });
    }
  }

  async function save(index: number) {
    const result = results[index];
    if (!result || saved[index] || saving[index]) return;
    setSaving((s) => ({ ...s, [index]: true }));
    try {
      const res = await fetch("/api/studio/designs", {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ imageBase64: result.imageBase64, preferences: result.preferences }),
      });
      const payload = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      if (!res.ok) throw new Error(payload?.error?.message ?? "This design could not be saved.");
      setSaved((s) => ({ ...s, [index]: true }));
      toast.success("Saved to your wardrobe");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "This design could not be saved.");
    } finally {
      setSaving((s) => ({ ...s, [index]: false }));
    }
  }

  function download(index: number) {
    const result = results[index];
    if (!result) return;
    const a = document.createElement("a");
    a.href = toImageDataUrl(result.imageBase64);
    a.download = `fashley-${kind}-design-${index + 1}.${imageExtension(result.imageBase64)}`;
    a.click();
  }

  return (
    <StudioShell title={`${options.title} studio`}>
      <div className="studio-workbench">
        <section className="studio-controls">
          <h2 className="font-sans text-lg font-semibold tracking-tight">
            Your {options.material} photo
          </h2>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="sr-only"
            aria-label={`Upload your ${options.material} photo`}
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {/* capture="environment" opens the rear camera directly on phones,
              so the fabric can be photographed in place instead of hunted
              through the photo library. */}
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            aria-label={`Take a photo of your ${options.material}`}
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            aria-label={
              fabric
                ? `Change your ${options.material} photo`
                : `Upload your ${options.material} photo by clicking or dropping a file`
            }
            className={`material-upload mt-3 cursor-pointer rounded-lg border border-dashed p-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
              dragging ? "border-primary bg-accent" : "border-border hover:bg-accent/50"
            }`}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            {fabric ? (
              <span className="dropzone-preview">
                <img src={fabric.previewUrl} alt="Your uploaded material" />
                <span className="dropzone-change">Change photo</span>
              </span>
            ) : (
              <span className="dropzone-empty">
                <ImagePlus className="h-8 w-8" aria-hidden="true" />
                <span className="dropzone-title">Drop your {options.material} photo here</span>
                <span className="dropzone-hint">
                  or click to browse. JPG or PNG, in clear light.
                </span>
              </span>
            )}
          </button>
          <Button
            type="button"
            variant="outline"
            className="mt-3 min-h-11 w-full rounded-full"
            onClick={() => void openCamera()}
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            {fabric ? "Retake photo" : "Take a photo"}
          </Button>
          {fabric &&
            fabric.warnings.map((w) => (
              <p key={w} className="mt-2 text-sm text-muted-foreground">
                {w}
              </p>
            ))}

          <h2 className="mt-8 font-sans text-lg font-semibold tracking-tight">Design choices</h2>
          <div className="mt-3 space-y-5">
            <ChipGroup
              id="studio-category"
              label={options.label}
              values={options.categories}
              value={category}
              onChange={setCategory}
            />
            <ChipGroup
              id="studio-style"
              label="Style"
              values={options.styles}
              value={style}
              onChange={setStyle}
            />
            <ChipGroup
              id="studio-occasion"
              label="Occasion"
              values={OCCASIONS}
              value={occasion}
              onChange={setOccasion}
            />
            {kind !== "outfits" && (
              <ChipGroup
                id="studio-hardware"
                label="Hardware"
                values={HARDWARE}
                value={hardware}
                onChange={setHardware}
              />
            )}
            <div className="space-y-1.5">
              <Label htmlFor="studio-notes">Extra details (optional)</Label>
              <Input
                id="studio-notes"
                value={notes}
                maxLength={200}
                placeholder={options.example}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <p id="studio-inspiration" className="text-sm font-medium">
                Inspiration photo (optional)
              </p>
              <p className="text-sm text-muted-foreground">
                A look you like. We borrow its shape, not its colours.
              </p>
              <input
                ref={inspirationInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                aria-labelledby="studio-inspiration"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  prepareFabric(file)
                    .then((checked) => {
                      if (inspiration) URL.revokeObjectURL(inspiration.previewUrl);
                      setInspiration(checked);
                    })
                    .catch((error: unknown) =>
                      toast.error(
                        error instanceof Error ? error.message : "That photo couldn't be read.",
                      ),
                    );
                }}
              />
              {inspiration ? (
                <div className="flex items-center gap-3">
                  <img
                    src={inspiration.previewUrl}
                    alt="Your inspiration photo"
                    className="h-16 w-16 rounded-md object-cover"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      URL.revokeObjectURL(inspiration.previewUrl);
                      setInspiration(null);
                    }}
                  >
                    <X className="h-4 w-4" /> Remove
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => inspirationInput.current?.click()}
                >
                  <ImagePlus className="h-4 w-4" /> Add a photo
                </Button>
              )}
            </div>
            <div className="space-y-1.5">
              <p id="studio-count" className="text-sm font-medium">
                How many designs
              </p>
              <div className="chip-group" role="group" aria-labelledby="studio-count">
                {Array.from({ length: maxDesigns }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    className="chip"
                    onClick={() => setCount(n)}
                    aria-pressed={count === n}
                  >
                    {n === 1 ? "1 design" : `${n} designs`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <Button
            className="mt-6 w-full rounded-full"
            size="lg"
            disabled={!fabric || running}
            onClick={() => void generate()}
          >
            {running ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" /> Generating…
              </>
            ) : (
              "Generate designs"
            )}
          </Button>
          {!fabric && <p className="mt-2 text-sm text-muted-foreground">Upload a photo first.</p>}
          {fabric && billing.data && (
            <p className="mt-2 text-sm text-muted-foreground">
              {usageLine(billing.data, count)} ·{" "}
              <Link to="/billing" className="underline">
                {billing.data.usage.tier === "pro" ? "Plan & credits" : "Go Pro"}
              </Link>
            </p>
          )}
        </section>

        <section className="studio-canvas" aria-live="polite" aria-busy={running}>
          <h2 className="font-sans text-lg font-semibold tracking-tight">Your designs</h2>
          {running && (
            <>
              <p className="mt-4 text-sm text-muted-foreground" role="status">
                Generating your designs. This can take a minute.
              </p>
              {/* Skeleton tiles match the result grid, so the layout does not
                  jump when the real designs land. */}
              <div className="mt-4 grid gap-4 sm:grid-cols-2" aria-hidden="true">
                {Array.from({ length: Math.max(0, count - results.length) }).map((_, i) => (
                  <div key={i} className="result-skeleton" />
                ))}
              </div>
            </>
          )}
          {!running && results.length === 0 && (
            <div className="canvas-empty">
              <span>Room for your next idea.</span>
              <p>
                Upload your material and choose the details on the left. Your design previews will
                appear here, ready to compare and save.
              </p>
              <p>Concept previews, not sewing patterns.</p>
            </div>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {results.map((r, i) => (
              <figure key={i} className="result-card">
                <button
                  type="button"
                  className="result-media"
                  aria-label={`View generated ${kind} design ${i + 1} full size`}
                  onClick={() => setLightboxIndex(i)}
                >
                  <img
                    src={toImageDataUrl(r.imageBase64)}
                    alt={`Generated ${kind} design ${i + 1}`}
                    className="aspect-square w-full object-cover"
                  />
                  <span className="media-expand-hint" aria-hidden="true">
                    <Expand className="h-4 w-4" /> View
                  </span>
                </button>
                <figcaption className="mt-2 text-sm text-muted-foreground">
                  {r.name ? (
                    <span className="block font-medium text-foreground">{r.name}</span>
                  ) : null}
                  {r.preferences.category} · {r.preferences.style}
                </figcaption>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" disabled={saved[i] || saving[i]} onClick={() => void save(i)}>
                    {saved[i] ? "Saved" : saving[i] ? "Saving…" : "Save"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => download(i)}>
                    <Download className="h-4 w-4" /> Download
                  </Button>
                </div>
              </figure>
            ))}
          </div>
          <ImageLightbox
            image={
              lightboxIndex !== null && results[lightboxIndex]
                ? {
                    src: toImageDataUrl(results[lightboxIndex].imageBase64),
                    alt: `Generated ${kind} design ${lightboxIndex + 1}`,
                    caption: `${results[lightboxIndex].preferences.category} · ${results[lightboxIndex].preferences.style}`,
                  }
                : null
            }
            onClose={() => setLightboxIndex(null)}
            actions={
              lightboxIndex !== null && results[lightboxIndex] ? (
                <>
                  <Button
                    size="sm"
                    disabled={saved[lightboxIndex] || saving[lightboxIndex]}
                    onClick={() => void save(lightboxIndex)}
                  >
                    {saved[lightboxIndex] ? "Saved" : saving[lightboxIndex] ? "Saving…" : "Save"}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => download(lightboxIndex)}>
                    <Download className="h-4 w-4" /> Download
                  </Button>
                </>
              ) : undefined
            }
          />
        </section>
      </div>
      <Dialog
        open={cameraOpen}
        onOpenChange={(open) => {
          setCameraOpen(open);
          if (!open) stopCamera();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Take a photo of your {options.material}</DialogTitle>
          </DialogHeader>
          <div className="relative">
            <video
              ref={(node) => {
                videoRef.current = node;
                if (node && streamRef.current && node.srcObject !== streamRef.current) {
                  node.srcObject = streamRef.current;
                  void node.play().catch(() => undefined);
                }
              }}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => setCameraReady(true)}
              className="aspect-[4/3] w-full rounded-2xl bg-black object-cover"
              aria-label="Camera preview"
            />
            {!cameraReady ? (
              <p
                role="status"
                className="absolute inset-0 flex items-center justify-center text-sm text-white"
              >
                Starting camera…
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 rounded-full"
              onClick={() => {
                setCameraOpen(false);
                stopCamera();
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="min-h-11 rounded-full"
              disabled={!cameraReady}
              onClick={capturePhoto}
            >
              <Camera className="h-4 w-4" aria-hidden="true" /> Take photo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </StudioShell>
  );
}

export function StudioApp({ kind }: { kind: DesignKind }) {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto max-w-6xl px-5 py-12" role="status">
          Loading your design studio…
        </main>
      </div>
    );
  }
  if (isSignedIn) {
    return (
      <div className="min-h-screen">
        <Studio kind={kind} />
      </div>
    );
  }
  return (
    <div className="min-h-screen">
      <SiteHeader />
      <SignedOutStudio kind={kind} />
    </div>
  );
}

export function StudioGate({ kind }: { kind: DesignKind }) {
  if (!clerkConfigured) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <DesignPreview kind={kind} />
        <section className="mx-auto max-w-md px-5 pb-16">
          <TailorSignInPanel redirectTo={KIND_ROUTES[kind]} />
        </section>
      </div>
    );
  }
  return <StudioApp kind={kind} />;
}
