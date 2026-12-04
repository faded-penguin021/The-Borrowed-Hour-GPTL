// @vitest-environment jsdom
//
// Request-shaping invariants of the provider adapters that break silently at
// runtime: the Anthropic CORS opt-in (without it every direct browser call is
// blocked in preflight) and the health-check ping parameters (current
// Anthropic/OpenAI flagships reject `temperature`, and OpenAI's Responses API
// floors max_output_tokens at 16).

import { describe, it, expect, vi, afterEach } from "vitest";
import { PROVIDERS, getProviderKey, checkProviderHealth, applyProxyToRequest, REASONING_HEADROOM } from "../llm/providers";

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).ANTHROPIC_API_KEY;
  delete (window as unknown as Record<string, unknown>).MISTRAL_API_KEY;
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("anthropic request shaping", () => {
  it("sends the direct-browser-access CORS opt-in on every request", () => {
    const request = PROVIDERS.anthropic.buildRequest({
      sys: "s",
      msgs: [{ role: "user", content: "hi" }],
      useTool: false,
      model: "claude-sonnet-5",
      maxTokens: 16,
      tool: null,
      apiKey: "k"
    });
    expect(request.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(request.headers["x-api-key"]).toBe("k");
    // buildStreamRequest delegates to buildRequest, so streaming inherits it.
    expect(PROVIDERS.anthropic.buildStreamRequest).toBeDefined();
  });
});

describe("checkProviderHealth ping", () => {
  it("omits temperature and uses a max_tokens current models accept", async () => {
    (window as unknown as Record<string, string>).ANTHROPIC_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await checkProviderHealth("anthropic");
    expect(result.ok).toBe(true);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.temperature).toBeUndefined();
    expect(body.max_tokens).toBe(16);
  });

  it("sends no reasoning hint or headroom to a thinking model (D-032)", async () => {
    (window as unknown as Record<string, string>).GEMINI_API_KEY = "k";
    (window as unknown as Record<string, string>).OPENAI_API_KEY = "k";
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);
    await checkProviderHealth("gemini", "gemini-3.8-flash");
    await checkProviderHealth("openai", "gpt-6.2-sol");
    const gemini = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    const openai = JSON.parse((fetchMock.mock.calls[1][1] as { body: string }).body);
    expect(gemini.generationConfig.thinkingConfig).toBeUndefined();
    expect(gemini.generationConfig.maxOutputTokens).toBe(16);
    expect(openai.reasoning).toBeUndefined();
    expect(openai.max_output_tokens).toBe(16);
    delete (window as unknown as Record<string, unknown>).GEMINI_API_KEY;
    delete (window as unknown as Record<string, unknown>).OPENAI_API_KEY;
  });
});

describe("checkProviderHealth via BYOB proxy", () => {
  it("routes the ping through the proxy, keyless, with key headers stripped", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await checkProviderHealth("anthropic", undefined, "https://proxy.example/llm");
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url.startsWith("https://proxy.example/llm?target=")).toBe(true);
    expect(init.headers["x-api-key"]).toBeUndefined();
  });

  it("appends with & when the proxy URL already carries query params", () => {
    const request = { url: "https://api.example/v1/chat", headers: {} };
    applyProxyToRequest(request, "https://proxy.example/llm?token=abc");
    expect(request.url).toBe(
      `https://proxy.example/llm?token=abc&target=${encodeURIComponent("https://api.example/v1/chat")}`
    );
  });
});

describe("getProviderKey allowMissing", () => {
  it("returns empty for a missing key only when the caller allows it", async () => {
    await expect(getProviderKey("mistral", { allowMissing: true })).resolves.toBe("");
    await expect(getProviderKey("mistral")).rejects.toThrow();
  });
});

describe("gemini sampling-parameter deprecation", () => {
  const build = (model: string) => PROVIDERS.gemini.buildRequest({
    sys: "s",
    msgs: [{ role: "user", content: "hi" }],
    useTool: false,
    model,
    maxTokens: 64,
    temperature: 0.6,
    tool: null,
    apiKey: "k"
  }).body as { generationConfig: Record<string, unknown> };

  it("omits temperature for 3.5+ models, which ignore it and will 400 on it", () => {
    expect(build("gemini-3.6-flash").generationConfig.temperature).toBeUndefined();
    expect(build("gemini-3.5-flash-lite").generationConfig.temperature).toBeUndefined();
    expect(build("gemini-4.0-pro").generationConfig.temperature).toBeUndefined();
  });

  it("still sends temperature for older models that honor it", () => {
    expect(build("gemini-3.1-flash-lite").generationConfig.temperature).toBe(0.6);
    expect(build("gemini-2.5-flash").generationConfig.temperature).toBe(0.6);
  });
});

describe("gemini thinking budget (D-032)", () => {
  const build = (model: string, extra: { useTool?: boolean; skipReasoningHint?: boolean } = {}) => PROVIDERS.gemini.buildRequest({
    sys: "s",
    msgs: [{ role: "user", content: "hi" }],
    useTool: extra.useTool ?? false,
    model,
    maxTokens: 1200,
    temperature: 0.6,
    tool: { name: "t", description: "d", input_schema: { type: "object" } },
    apiKey: "k",
    skipReasoningHint: extra.skipReasoningHint
  }).body as { generationConfig: Record<string, unknown> };

  it("adds thinking headroom on top of the visible cap for thinking models", () => {
    expect(build("gemini-3.8-flash").generationConfig.maxOutputTokens).toBe(1200 + REASONING_HEADROOM);
    expect(build("gemini-4-neon", { useTool: true }).generationConfig.maxOutputTokens).toBe(1200 + REASONING_HEADROOM);
    expect(build("gemini-2.5-flash").generationConfig.maxOutputTokens).toBe(1200 + REASONING_HEADROOM);
  });

  it("leaves the cap alone for models that do not think", () => {
    expect(build("gemini-2.0-flash").generationConfig.maxOutputTokens).toBe(1200);
    expect(build("gemma-4-31b-it").generationConfig.maxOutputTokens).toBe(1200);
  });

  it("asks 3.x+ for light thinking on prose calls only", () => {
    expect(build("gemini-3.8-flash").generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(build("gemini-4-neon").generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(build("gemini-4-neon", { useTool: true }).generationConfig.thinkingConfig).toBeUndefined();
    expect(build("gemini-2.5-flash").generationConfig.thinkingConfig).toBeUndefined();
    expect(build("gemini-3.8-flash", { skipReasoningHint: true }).generationConfig.thinkingConfig).toBeUndefined();
  });

  it("flags a MAX_TOKENS stream event as truncated", () => {
    const ev = (finishReason?: string) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "x" }] }, finishReason }] })}`;
    expect(PROVIDERS.gemini.parseStreamEvent!(ev("MAX_TOKENS"))?.truncated).toBe(true);
    expect(PROVIDERS.gemini.parseStreamEvent!(ev("STOP"))?.truncated).toBeUndefined();
    expect(PROVIDERS.gemini.parseStreamEvent!(ev())?.truncated).toBeUndefined();
  });
});

describe("openai reasoning budget (D-032)", () => {
  const build = (model: string, extra: { useTool?: boolean; skipReasoningHint?: boolean } = {}) => PROVIDERS.openai.buildRequest({
    sys: "s",
    msgs: [{ role: "user", content: "hi" }],
    useTool: extra.useTool ?? false,
    model,
    maxTokens: 1200,
    tool: { name: "t", description: "d", input_schema: { type: "object" } },
    apiKey: "k",
    skipReasoningHint: extra.skipReasoningHint
  }).body as Record<string, unknown>;

  it("adds headroom and asks for low effort on reasoning models' prose calls", () => {
    expect(build("gpt-5.6-luna").max_output_tokens).toBe(1200 + REASONING_HEADROOM);
    expect(build("gpt-6.2-sol").reasoning).toEqual({ effort: "low" });
    expect(build("gpt-6.2-sol", { useTool: true }).reasoning).toBeUndefined();
    expect(build("gpt-6.2-sol", { useTool: true }).max_output_tokens).toBe(1200 + REASONING_HEADROOM);
    expect(build("gpt-6.2-sol", { skipReasoningHint: true }).reasoning).toBeUndefined();
  });

  it("leaves non-reasoning models alone", () => {
    expect(build("gpt-4.1").max_output_tokens).toBe(1200);
    expect(build("gpt-4.1").reasoning).toBeUndefined();
  });
});

describe("stream truncation signals (D-032)", () => {
  const data = (o: unknown) => `data: ${JSON.stringify(o)}`;

  it("openai: response.incomplete for max_output_tokens", () => {
    expect(PROVIDERS.openai.parseStreamEvent!(data({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }))?.truncated).toBe(true);
    expect(PROVIDERS.openai.parseStreamEvent!(data({ type: "response.incomplete", response: { incomplete_details: { reason: "content_filter" } } }))?.truncated).toBeUndefined();
  });

  it("anthropic: message_delta stop_reason max_tokens", () => {
    expect(PROVIDERS.anthropic.parseStreamEvent!(data({ type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 5 } }))?.truncated).toBe(true);
    expect(PROVIDERS.anthropic.parseStreamEvent!(data({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }))?.truncated).toBeUndefined();
  });

  it("chat completions: finish_reason length", () => {
    expect(PROVIDERS.mistral.parseStreamEvent!(data({ choices: [{ delta: { content: "x" }, finish_reason: "length" }] }))?.truncated).toBe(true);
    expect(PROVIDERS.mistral.parseStreamEvent!(data({ choices: [{ delta: { content: "x" }, finish_reason: "stop" }] }))?.truncated).toBeUndefined();
  });
});
