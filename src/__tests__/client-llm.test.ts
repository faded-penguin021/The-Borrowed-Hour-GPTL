// @vitest-environment jsdom
//
// Request-level behavior of createLLMClient that the gameLoop tests (which
// stub callAPI itself) can't see: the temperature-rejection memo and the
// keyless BYOB proxy path. fetch is the only boundary stubbed — request
// building, key resolution, retry accounting, and extraction all run for real.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createLLMClient } from "../llm/client";
import { BorrowedError } from "../llm/errors";
import type { EngineConfig } from "../types";

const ENGINE: EngineConfig = { provider: "mistral", model: "mistral-large-latest" };
const KEY_WINDOW = "MISTRAL_API_KEY";
const KEY_STORAGE = "borrowed:mistral_api_key:v1";

const okResponse = (content: string) => ({
  ok: true,
  status: 200,
  text: async () => "",
  json: async () => ({ choices: [{ message: { content } }] })
});

const errResponse = (status: number, message: string) => ({
  ok: false,
  status,
  text: async () => JSON.stringify({ error: { message } })
});

function makeClient(getProxyUrl?: () => string | undefined) {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const client = createLLMClient({
    getDefaultEngine: () => ENGINE,
    onUsage: () => {},
    getProxyUrl
  });
  return { client, fetchMock };
}

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body);

afterEach(() => {
  delete (window as unknown as Record<string, unknown>)[KEY_WINDOW];
  localStorage.removeItem(KEY_STORAGE);
  vi.unstubAllGlobals();
});

describe("temperature-rejection memo", () => {
  beforeEach(() => {
    (window as unknown as Record<string, string>)[KEY_WINDOW] = "test-key-123";
  });

  it("retries without temperature after a 400 naming it, then omits it up front", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock
      .mockResolvedValueOnce(errResponse(400, "temperature is not supported with this model"))
      .mockResolvedValueOnce(okResponse("first"))
      .mockResolvedValueOnce(okResponse("second"));

    await expect(
      client.callAPI("sys", [{ role: "user", content: "hi" }], false, ENGINE, 100, 0.7)
    ).resolves.toBe("first");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock.mock.calls[0]).temperature).toBe(0.7);
    expect(bodyOf(fetchMock.mock.calls[1]).temperature).toBeUndefined();

    // Remembered for the session: the next call never sends temperature, so
    // there is no second failed round-trip to re-learn the rejection.
    await expect(
      client.callAPI("sys", [{ role: "user", content: "again" }], false, ENGINE, 100, 0.7)
    ).resolves.toBe("second");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock.mock.calls[2]).temperature).toBeUndefined();
  });

  it("does not swallow unrelated 400s", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock.mockResolvedValue(errResponse(400, "model not found"));
    await expect(
      client.callAPI("sys", [{ role: "user", content: "hi" }], false, ENGINE, 100, 0.7)
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("BYOB proxy", () => {
  it("works with no stored key: routes via the proxy and strips auth headers", async () => {
    const { client, fetchMock } = makeClient(() => "https://proxy.example/llm");
    fetchMock.mockResolvedValueOnce(okResponse("proxied"));
    await expect(
      client.callAPI("sys", [{ role: "user", content: "hi" }], false, ENGINE, 100, 0.7)
    ).resolves.toBe("proxied");
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url.startsWith("https://proxy.example/llm?target=")).toBe(true);
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("still demands a key when no proxy is configured", async () => {
    const { client, fetchMock } = makeClient();
    const err = await client
      .callAPI("sys", [{ role: "user", content: "hi" }], false, ENGINE, 100, 0.7)
      .catch((e) => e);
    expect(err).toBeInstanceOf(BorrowedError);
    expect((err as BorrowedError).detail).toMatch(/No Mistral API key/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("gemini thinking (D-032)", () => {
  const GEMINI: EngineConfig = { provider: "gemini", model: "gemini-3.8-flash" };
  const geminiOk = (text: string) => ({
    ok: true,
    status: 200,
    text: async () => "",
    json: async () => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] })
  });
  const sseResponse = (events: unknown[]) => {
    const bytes = new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
    return {
      ok: true,
      status: 200,
      body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } })
    };
  };

  beforeEach(() => {
    (window as unknown as Record<string, string>).GEMINI_API_KEY = "test-key-123";
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).GEMINI_API_KEY;
  });

  it("drops the hint on the streaming path too, and remembers it there", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock
      .mockResolvedValueOnce(errResponse(400, "thinking_level is not supported for this model"))
      .mockResolvedValueOnce(sseResponse([{ candidates: [{ content: { parts: [{ text: "Prose." }] }, finishReason: "STOP" }] }]));
    await expect(
      client.streamAPI("sys", [{ role: "user", content: "hi" }], GEMINI, 1200, 0.8, new AbortController().signal, () => {})
    ).resolves.toBe("Prose.");
    expect(bodyOf(fetchMock.mock.calls[0]).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(bodyOf(fetchMock.mock.calls[1]).generationConfig.thinkingConfig).toBeUndefined();
  });

  it("does not blame the hint for a 400 on a request that carried none", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock.mockResolvedValue(errResponse(400, "thinking budget is invalid"));
    await expect(
      client.callAPI("sys", [{ role: "user", content: "hi" }], true, GEMINI, 100, 0.7)
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a stalled stream as an error with its partial, not as finished prose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { client, fetchMock } = makeClient();
      const first = new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "You call down" }] } }] })}\n\n`);
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: new ReadableStream({ start(c) { c.enqueue(first); } })
      });
      const pending = client
        .streamAPI("sys", [{ role: "user", content: "hi" }], GEMINI, 1200, 0.8, new AbortController().signal, () => {})
        .catch((e) => e);
      await vi.advanceTimersByTimeAsync(61000);
      const err = await pending;
      expect(err).toBeInstanceOf(BorrowedError);
      expect((err as BorrowedError).detail).toMatch(/went silent/);
      expect((err as { partial?: string }).partial).toBe("You call down");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops thinkingLevel after a 400 naming it, then omits it up front", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock
      .mockResolvedValueOnce(errResponse(400, "thinking_level is not supported for this model"))
      .mockResolvedValueOnce(geminiOk("first"))
      .mockResolvedValueOnce(geminiOk("second"));

    await expect(client.callAPI("sys", [{ role: "user", content: "hi" }], false, GEMINI, 100, 0.7)).resolves.toBe("first");
    expect(bodyOf(fetchMock.mock.calls[0]).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    expect(bodyOf(fetchMock.mock.calls[1]).generationConfig.thinkingConfig).toBeUndefined();

    await expect(client.callAPI("sys", [{ role: "user", content: "again" }], false, GEMINI, 100, 0.7)).resolves.toBe("second");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock.mock.calls[2]).generationConfig.thinkingConfig).toBeUndefined();
  });

  it("surfaces a MAX_TOKENS stream as an error carrying the partial, not as finished prose", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock.mockResolvedValueOnce(sseResponse([
      { candidates: [{ content: { parts: [{ text: "You call down from the" }] } }] },
      { candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "MAX_TOKENS" }] }
    ]));
    const deltas: string[] = [];
    const err = await client
      .streamAPI("sys", [{ role: "user", content: "hi" }], GEMINI, 1200, 0.8, new AbortController().signal, (d) => deltas.push(d))
      .catch((e) => e);
    expect(err).toBeInstanceOf(BorrowedError);
    expect((err as BorrowedError).detail).toMatch(/output limit/);
    expect((err as { partial?: string }).partial).toBe("You call down from the");
    expect(deltas.join("")).toBe("You call down from the");
  });

  it("returns a stream that finished normally", async () => {
    const { client, fetchMock } = makeClient();
    fetchMock.mockResolvedValueOnce(sseResponse([
      { candidates: [{ content: { parts: [{ text: "Whole passage." }] }, finishReason: "STOP" }] }
    ]));
    await expect(
      client.streamAPI("sys", [{ role: "user", content: "hi" }], GEMINI, 1200, 0.8, new AbortController().signal, () => {})
    ).resolves.toBe("Whole passage.");
  });
});

describe("chat-completions stream withholds inline reasoning (D-032)", () => {
  beforeEach(() => {
    (window as unknown as Record<string, string>)[KEY_WINDOW] = "test-key-123";
  });

  it("never emits <think> content and returns only the prose", async () => {
    const { client, fetchMock } = makeClient();
    const chunks = ["<thi", "nk>Rule 1 (Floor): ch", "eck.</think>", "\n\nYou wake", " in the ring."];
    const bytes = new TextEncoder().encode(
      chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") + "data: [DONE]\n\n"
    );
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } })
    });
    const deltas: string[] = [];
    await expect(
      client.streamAPI("sys", [{ role: "user", content: "hi" }], ENGINE, 1200, 0.8, new AbortController().signal, (d) => deltas.push(d))
    ).resolves.toBe("You wake in the ring.");
    expect(deltas.join("")).toBe("You wake in the ring.");
  });

  it("passes a continuation's leading whitespace through, so it does not glue onto the partial", async () => {
    const { client, fetchMock } = makeClient();
    const bytes = new TextEncoder().encode(
      ["\n\n", "She turns."].map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("")
    );
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } })
    });
    const deltas: string[] = [];
    await expect(
      client.streamAPI("sys", [{ role: "user", content: "hi" }], ENGINE, 700, 0.8, new AbortController().signal, (d) => deltas.push(d))
    ).resolves.toBe("\n\nShe turns.");
    expect(deltas.join("")).toBe("\n\nShe turns.");
  });
});
