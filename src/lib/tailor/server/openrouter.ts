import type { MetaAdapter } from "./config";
import {
  err,
  errWithProviderDiagnostic,
  makeProviderDiagnostic,
  type ProviderDiagnostic,
} from "./errors";
import { diagnosticFromErrorBody, type MetaGenerateResult } from "./meta";

/**
 * Concept image generation through OpenRouter. Free accounts get Muse Image 2;
 * Pro accounts get Nano Banana 3. Fabric segmentation and understanding stay
 * on the Meta adapter.
 */
export type ImageTier = "free" | "pro";

/**
 * Image models an admin may assign to a tier. Each has a measured cost per
 * 1K design (USD, with a fabric reference image) and the OpenRouter API it
 * is served from. Anything outside this list is rejected.
 */
export const IMAGE_MODEL_CATALOGUE = {
  "meta/muse-image-2": { label: "Muse Image 2 (Meta)", costPerDesignUsd: 0.01, api: "images" },
  "black-forest-labs/flux-3-image-klein": {
    label: "FLUX 3 Klein",
    costPerDesignUsd: 0.009,
    api: "images",
  },
  "bytedance-seed/seedream-5-0-flash": {
    label: "Seedream 5.0 Flash",
    costPerDesignUsd: 0.018,
    api: "images",
  },
  "google/gemini-3.1-flash-lite-image": {
    label: "Nano Banana 2 Lite",
    costPerDesignUsd: 0.034,
    api: "chat",
  },
  "google/gemini-nano-banana-3": { label: "Nano Banana 3", costPerDesignUsd: 0.039, api: "chat" },
} as const satisfies Record<
  string,
  { label: string; costPerDesignUsd: number; api: "images" | "chat" }
>;
export type ImageModelId = keyof typeof IMAGE_MODEL_CATALOGUE;
export function isImageModelId(v: unknown): v is ImageModelId {
  return typeof v === "string" && Object.hasOwn(IMAGE_MODEL_CATALOGUE, v);
}

/** Default model per tier, used until an admin changes it in Settings. */
export const IMAGE_MODELS = {
  free: "meta/muse-image-2",
  pro: "google/gemini-nano-banana-3",
} as const satisfies Record<ImageTier, ImageModelId>;
/** Default designs per generation, per tier. */
export const MAX_DESIGNS_PER_GENERATION = { free: 2, pro: 3 } as const satisfies Record<
  ImageTier,
  number
>;
/** Default model, used where no tier is known. */
export const IMAGE_MODEL = IMAGE_MODELS.free;
export const IMAGE_PROMPT_VERSION = "concept-v3";

const CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
const IMAGES_URL = "https://openrouter.ai/api/v1/images/generations";
const unavailable = () => err("PROVIDER_UNAVAILABLE", "Image provider is unavailable.");
const unavailableWith = (diagnostic: ProviderDiagnostic) =>
  errWithProviderDiagnostic("PROVIDER_UNAVAILABLE", "Image provider is unavailable.", diagnostic);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function requiredText(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw unavailable();
  return v;
}
function stripDataUrl(url: string): string {
  return url.replace(/^data:image\/[a-z+.-]+;base64,/i, "");
}

/** Base64 of the first image in a chat completion (Nano Banana), without the data: prefix. */
function extractChatImageBase64(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body["choices"])) return null;
  for (const choice of body["choices"]) {
    const message = isRecord(choice) ? choice["message"] : null;
    if (!isRecord(message) || !Array.isArray(message["images"])) continue;
    for (const image of message["images"]) {
      const imageUrl = isRecord(image) ? image["image_url"] : null;
      const url = isRecord(imageUrl) ? imageUrl["url"] : null;
      if (typeof url !== "string" || !url.startsWith("data:")) continue;
      const b64 = stripDataUrl(url);
      if (b64) return b64;
    }
  }
  return null;
}

/** Base64 of the first image from the Images API (Muse Image 2). */
function extractImagesApiBase64(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body["data"])) return null;
  for (const item of body["data"]) {
    if (!isRecord(item)) continue;
    if (typeof item["b64_json"] === "string" && item["b64_json"]) return item["b64_json"];
    const url = item["url"];
    if (typeof url === "string" && url.startsWith("data:")) {
      const b64 = stripDataUrl(url);
      if (b64) return b64;
    }
  }
  return null;
}

export function createOpenRouterImageGenerator(
  resolveApiKey: () => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
): Pick<MetaAdapter, "generateConcept"> {
  async function post(
    url: string,
    payload: Record<string, unknown>,
  ): Promise<{ body: unknown; status: number; key: string }> {
    let key: string | null;
    try {
      key = await resolveApiKey();
    } catch (e) {
      throw unavailableWith(
        makeProviderDiagnostic({
          providerStatus: null,
          failureKind: "provider_error",
          providerErrorMessage: e instanceof Error ? e.message : null,
        }),
      );
    }
    if (!key)
      throw unavailableWith(
        makeProviderDiagnostic({ providerStatus: null, failureKind: "missing_api_key" }),
      );
    let res: Response;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "X-Title": "Fashley",
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      throw unavailableWith(
        makeProviderDiagnostic({
          providerStatus: null,
          failureKind: "network_error",
          providerErrorMessage: e instanceof Error ? e.message : null,
          secrets: [key],
        }),
      );
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) throw unavailableWith(diagnosticFromErrorBody(res.status, text, key));
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw unavailableWith(
        makeProviderDiagnostic({
          providerStatus: res.status,
          failureKind: "non_json_response",
          secrets: [key],
        }),
      );
    }
    // OpenRouter can answer 200 with an upstream error in the body.
    if (isRecord(body) && isRecord(body["error"]))
      throw unavailableWith(diagnosticFromErrorBody(res.status, text, key));
    return { body, status: res.status, key };
  }

  return {
    async generateConcept(input: unknown): Promise<MetaGenerateResult> {
      if (!isRecord(input)) throw unavailable();
      const prompt = requiredText(input["prompt"]);
      const imageDataUrl =
        input["imageDataUrl"] === undefined || input["imageDataUrl"] === null
          ? undefined
          : requiredText(input["imageDataUrl"]);
      // Extra images after the material: shape references (style library or
      // the customer's inspiration photo). Order matters: the prompt names
      // the first image as the material and the second as the reference.
      const references = Array.isArray(input["referenceDataUrls"])
        ? input["referenceDataUrls"]
            .filter((u): u is string => typeof u === "string" && u.startsWith("data:image/"))
            .slice(0, 2)
        : [];
      const images = [...(imageDataUrl ? [imageDataUrl] : []), ...references];
      // An explicit catalogue model wins; otherwise the tier's default.
      const tier: ImageTier = input["tier"] === "pro" ? "pro" : "free";
      const model: ImageModelId = isImageModelId(input["model"])
        ? input["model"]
        : IMAGE_MODELS[tier];

      let body: unknown;
      let status: number;
      let imageBase64: string | null;
      if (IMAGE_MODEL_CATALOGUE[model].api === "chat") {
        const content: Record<string, unknown>[] = [{ type: "text", text: prompt }];
        for (const url of images) content.push({ type: "image_url", image_url: { url } });
        ({ body, status } = await post(CHAT_COMPLETIONS_URL, {
          model,
          modalities: ["image", "text"],
          messages: [{ role: "user", content }],
        }));
        imageBase64 = extractChatImageBase64(body);
      } else {
        ({ body, status } = await post(IMAGES_URL, {
          model,
          prompt,
          n: 1,
          aspect_ratio: "3:4",
          resolution: "1K",
          response_format: "b64_json",
          ...(images.length
            ? {
                input_references: images.map((url) => ({
                  type: "image_url",
                  image_url: { url },
                })),
              }
            : {}),
        }));
        imageBase64 = extractImagesApiBase64(body);
      }
      if (!imageBase64)
        throw unavailableWith(
          makeProviderDiagnostic({ providerStatus: status, failureKind: "unparseable_output" }),
        );
      return {
        providerRequestId: isRecord(body) && typeof body["id"] === "string" ? body["id"] : null,
        modelId: model,
        imageBase64,
      };
    },
  };
}

/** The Meta adapter with concept generation served by the given image generator. */
export function withImageGenerator(
  meta: MetaAdapter,
  images: Pick<MetaAdapter, "generateConcept">,
): MetaAdapter {
  return {
    segmentFabric: (input) => meta.segmentFabric(input),
    understandFabric: (input) => meta.understandFabric(input),
    assembleBrief: (input) => meta.assembleBrief(input),
    generateConcept: (input) => images.generateConcept(input),
  };
}
