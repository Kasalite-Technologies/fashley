import { describe, expect, it } from "vitest";
import { createMetaAdapter } from "./meta";
import { createOpenRouterImageGenerator, IMAGE_MODEL, withImageGenerator } from "./openrouter";

type FetchCall = { url: string; init?: RequestInit | undefined };
function fakeFetch(body: unknown, status = 200) {
  const calls: FetchCall[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}
const key = async () => "test-secret-key";
const imageResponse = (url: string) => ({
  id: "gen-123",
  choices: [
    {
      message: {
        role: "assistant",
        content: "",
        images: [{ type: "image_url", image_url: { url } }],
      },
    },
  ],
});

describe("createOpenRouterImageGenerator", () => {
  it("sends Nano Banana 3 a text + fabric image request and returns bare base64", async () => {
    const { calls, fetchFn } = fakeFetch(imageResponse("data:image/jpeg;base64,/9j/AAAA"));
    const gen = createOpenRouterImageGenerator(key, fetchFn);
    const result = await gen.generateConcept({
      prompt: "a dress",
      imageDataUrl: "data:image/png;base64,AAA",
    });
    expect(result).toEqual({
      providerRequestId: "gen-123",
      modelId: "google/gemini-nano-banana-3",
      imageBase64: "/9j/AAAA",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-secret-key");
    const sent = JSON.parse(String(calls[0]!.init!.body));
    expect(sent.model).toBe(IMAGE_MODEL);
    expect(sent.modalities).toEqual(["image", "text"]);
    expect(sent.messages[0].content).toEqual([
      { type: "text", text: "a dress" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
    ]);
  });

  it("sends text only when there is no fabric image", async () => {
    const { calls, fetchFn } = fakeFetch(imageResponse("data:image/png;base64,iVBOR"));
    await createOpenRouterImageGenerator(key, fetchFn).generateConcept({ prompt: "a dress" });
    const sent = JSON.parse(String(calls[0]!.init!.body));
    expect(sent.messages[0].content).toEqual([{ type: "text", text: "a dress" }]);
  });

  it("fails closed without an API key and without calling fetch", async () => {
    const { calls, fetchFn } = fakeFetch(imageResponse("data:image/png;base64,AAA"));
    const error = await createOpenRouterImageGenerator(async () => null, fetchFn)
      .generateConcept({ prompt: "a dress" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect((error as { providerDiagnostic?: unknown }).providerDiagnostic).toMatchObject({
      failureKind: "missing_api_key",
    });
    expect(calls).toHaveLength(0);
  });

  it("records a redacted diagnostic for HTTP 401 without leaking the key", async () => {
    const body = JSON.stringify({
      error: { code: 401, message: `User not found test-secret-key ${"word ".repeat(100)}` },
    });
    const { fetchFn } = fakeFetch(body, 401);
    const error = await createOpenRouterImageGenerator(key, fetchFn)
      .generateConcept({ prompt: "a dress" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    const diagnostic = (error as { providerDiagnostic?: Record<string, unknown> })
      .providerDiagnostic!;
    expect(diagnostic).toMatchObject({ providerStatus: 401, failureKind: "http_error" });
    expect(JSON.stringify(diagnostic)).not.toContain("test-secret-key");
    expect(String(diagnostic["providerErrorMessage"]).length).toBeLessThanOrEqual(200);
  });

  it("treats an error body on HTTP 200 as a provider failure", async () => {
    const { fetchFn } = fakeFetch({ error: { code: 502, message: "upstream overloaded" } });
    const error = await createOpenRouterImageGenerator(key, fetchFn)
      .generateConcept({ prompt: "a dress" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect((error as { providerDiagnostic?: unknown }).providerDiagnostic).toMatchObject({
      providerStatus: 200,
      providerErrorCode: "502",
    });
  });

  it("records unparseable_output when the response has no image", async () => {
    const { fetchFn } = fakeFetch({ id: "gen-1", choices: [{ message: { content: "no" } }] });
    const error = await createOpenRouterImageGenerator(key, fetchFn)
      .generateConcept({ prompt: "a dress" })
      .catch((e: unknown) => e);
    expect((error as { providerDiagnostic?: unknown }).providerDiagnostic).toMatchObject({
      providerStatus: 200,
      failureKind: "unparseable_output",
    });
  });

  it("maps network errors to PROVIDER_UNAVAILABLE", async () => {
    const gen = createOpenRouterImageGenerator(key, (async () => {
      throw new Error("network down");
    }) as typeof fetch);
    await expect(gen.generateConcept({ prompt: "a dress" })).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });
});

describe("withImageGenerator", () => {
  it("keeps Meta for fabric analysis and uses OpenRouter for concepts", async () => {
    const meta = fakeFetch({ id: "req_seg", output_text: '{"regions":[]}' });
    const openRouter = fakeFetch(imageResponse("data:image/jpeg;base64,/9j/AAAA"));
    const adapter = withImageGenerator(
      createMetaAdapter(key, meta.fetchFn),
      createOpenRouterImageGenerator(key, openRouter.fetchFn),
    );
    await adapter.segmentFabric({ imageDataUrl: "data:image/png;base64,AAA", prompt: "fabric" });
    await adapter.generateConcept({ prompt: "a dress" });
    expect(meta.calls.map((c) => c.url)).toEqual(["https://api.meta.ai/v1/responses"]);
    expect(openRouter.calls.map((c) => c.url)).toEqual([
      "https://openrouter.ai/api/v1/chat/completions",
    ]);
  });
});
