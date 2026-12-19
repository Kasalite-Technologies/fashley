import type { MetaAdapter } from "./config";
import {
  err,
  errWithProviderDiagnostic,
  makeProviderDiagnostic,
  type ProviderDiagnostic,
} from "./errors";
import { diagnosticFromErrorBody, type MetaGenerateResult } from "./meta";

/**
 * Concept image generation through OpenRouter (Nano Banana 3).
 * Fabric segmentation and understanding stay on the Meta adapter.
 */
export const IMAGE_MODEL = "google/gemini-nano-banana-3";
export const IMAGE_PROMPT_VERSION = "concept-v3";

const CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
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

/** Base64 payload of the first image in an OpenRouter chat completion, without the data: prefix. */
function extractImageBase64(body: unknown): string | null {
  if (!isRecord(body) || !Array.isArray(body["choices"])) return null;
  for (const choice of body["choices"]) {
    const message = isRecord(choice) ? choice["message"] : null;
    if (!isRecord(message) || !Array.isArray(message["images"])) continue;
    for (const image of message["images"]) {
      const imageUrl = isRecord(image) ? image["image_url"] : null;
      const url = isRecord(imageUrl) ? imageUrl["url"] : null;
      if (typeof url !== "string") continue;
      const b64 = url.replace(/^data:image\/[a-z+.-]+;base64,/i, "");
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
      res = await fetchFn(CHAT_COMPLETIONS_URL, {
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
    try {
      return { body: JSON.parse(text) as unknown, status: res.status, key };
    } catch {
      throw unavailableWith(
        makeProviderDiagnostic({
          providerStatus: res.status,
          failureKind: "non_json_response",
          secrets: [key],
        }),
      );
    }
  }

  return {
    async generateConcept(input: unknown): Promise<MetaGenerateResult> {
      if (!isRecord(input)) throw unavailable();
      const prompt = requiredText(input["prompt"]);
      const imageDataUrl =
        input["imageDataUrl"] === undefined || input["imageDataUrl"] === null
          ? undefined
          : requiredText(input["imageDataUrl"]);
      const content: Record<string, unknown>[] = [{ type: "text", text: prompt }];
      if (imageDataUrl) content.push({ type: "image_url", image_url: { url: imageDataUrl } });
      const { body, status, key } = await post({
        model: IMAGE_MODEL,
        modalities: ["image", "text"],
        messages: [{ role: "user", content }],
      });
      // OpenRouter can answer 200 with an upstream error in the body.
      if (isRecord(body) && isRecord(body["error"]))
        throw unavailableWith(diagnosticFromErrorBody(status, JSON.stringify(body), key));
      const imageBase64 = extractImageBase64(body);
      if (!imageBase64)
        throw unavailableWith(
          makeProviderDiagnostic({ providerStatus: status, failureKind: "unparseable_output" }),
        );
      return {
        providerRequestId: isRecord(body) && typeof body["id"] === "string" ? body["id"] : null,
        modelId: IMAGE_MODEL,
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
