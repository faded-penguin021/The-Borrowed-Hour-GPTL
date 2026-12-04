import type {
  BuildRequestParams,
  ChatCompletionsProviderConfig,
  ChatMessage,
  ProviderAdapter,
  ProviderRequest,
  StreamEvent,
  ToolDefinition,
} from "../types";
import { BorrowedError } from "./errors";

// Minimal shapes for the untyped provider-response JSON we read below.
interface ContentPart {
  text?: unknown;
  content?: unknown;
}
interface OpenAIResponse {
  output_text?: unknown;
  output?: Array<{ type?: unknown; content?: Array<{ type?: unknown; text?: unknown; output_text?: unknown }> }>;
}
interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
}
interface ClaudeResponse {
  content?: Array<{ type?: unknown; text?: unknown }>;
}
interface ChatChoice {
  message?: { content?: unknown; tool_calls?: Array<{ function?: { arguments?: unknown } }>; function_call?: { arguments?: unknown } };
  finish_reason?: unknown;
}
interface ChatResponse {
  choices?: ChatChoice[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export const normalizeContent = (content: unknown): string => {
  if (typeof content === "string")
    return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === "string")
        return part;
      const p = part as ContentPart;
      if (p && typeof p.text === "string")
        return p.text;
      if (p && typeof p.content === "string")
        return p.content;
      return "";
    }).filter(Boolean).join(`
`);
  }
  return String(content ?? "");
};

export const extractOpenAIText = (data: unknown): string => {
  const d = data as OpenAIResponse;
  if (typeof d.output_text === "string" && d.output_text.trim())
    return d.output_text.trim();
  const chunks: string[] = [];
  for (const item of d.output || []) {
    if (item.type && item.type !== "message")
      continue;
    for (const part of item.content || []) {
      if (part.type && part.type !== "output_text")
        continue;
      if (typeof part.text === "string")
        chunks.push(part.text);
      if (typeof part.output_text === "string")
        chunks.push(part.output_text);
    }
  }
  return chunks.join(`
`).trim();
};

export const extractGeminiText = (data: unknown): string => {
  const d = data as GeminiResponse;
  const chunks: string[] = [];
  for (const candidate of d.candidates || []) {
    for (const part of candidate.content?.parts || []) {
      if (typeof part.text === "string")
        chunks.push(part.text);
    }
  }
  return chunks.join(`
`).trim();
};

export const extractClaudeText = (data: unknown): string => {
  const d = data as ClaudeResponse;
  const chunks: string[] = [];
  for (const part of d.content || []) {
    if (part.type === "text" && typeof part.text === "string")
      chunks.push(part.text);
  }
  return chunks.join(`
`).trim();
};

export const normalizeChatMessages = (sys: string, msgs: ChatMessage[]): ChatMessage[] => [
  { role: "system", content: sys },
  ...msgs.map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: normalizeContent(m.content)
  } as ChatMessage))
];

// Some OpenAI-compatible servers (Qwen on Groq/Cerebras, Ollama, LM Studio)
// inline a reasoning model's chain of thought in `content` as <think>…</think>,
// sometimes with the opening tag dropped. None of it is the answer. D-032.
const THINK_OPEN = /<think(?:ing)?>/i;
const THINK_CLOSE = /<\/think(?:ing)?>/i;
const LEADING_THINK = /^\s*<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>\s*/i;
const THINK_BLOCK = /<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi;

// Tagged blocks only, and nothing else touched: every result is a prefix of
// the result for any longer input, which is what lets a stream emit it. D-033.
export const removeThinkBlocks = (text: string): string => {
  const out = text.replace(LEADING_THINK, "").replace(THINK_BLOCK, "");
  const open = out.search(THINK_OPEN);
  return open === -1 ? out : out.slice(0, open);
};

// Whole responses can also be judged on an orphan closing tag (reasoning whose
// opening tag the server dropped). A stream cannot: by the time the tag
// arrives the reasoning before it has already been shown.
export const stripThinkBlocks = (text: string): string => {
  const out = removeThinkBlocks(text);
  const close = THINK_CLOSE.exec(out);
  return close ? out.slice(close.index + close[0].length).replace(/^\s+/, "") : out;
};

// The visible text of a stream so far: tagged blocks removed, and anything
// that could still turn out to be one — a trailing fragment of an opening
// tag, or a whitespace-only lead-in to a first block — held back.
export const streamVisibleText = (raw: string): string => {
  let visible = removeThinkBlocks(raw);
  const lt = visible.lastIndexOf("<");
  if (lt !== -1 && "<thinking>".startsWith(visible.slice(lt).toLowerCase()))
    visible = visible.slice(0, lt);
  return visible.trim() ? visible : "";
};

export const extractChatText = (data: unknown): string => {
  const d = data as ChatResponse;
  const chunks: string[] = [];
  for (const choice of d.choices || []) {
    const content = choice.message?.content;
    if (typeof content === "string" && content)
      chunks.push(content);
    else
      chunks.push(normalizeContent(content));
  }
  return stripThinkBlocks(chunks.join(`
`)).trim();
};

export const sseEventData = (rawEvent: string): string => {
  const dataLines: string[] = [];
  for (const line of rawEvent.split(`
`)) {
    if (line.startsWith("data:"))
      dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  return dataLines.join(`
`).trim();
};

export const parseChatStreamEvent = (rawEvent: string): StreamEvent | null => {
  const data = sseEventData(rawEvent);
  if (!data || data === "[DONE]")
    return null;
  let json: {
    choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
    usage?: { prompt_tokens?: number; input_tokens?: number; completion_tokens?: number; output_tokens?: number };
    error?: { message?: string };
  };
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const out: StreamEvent = {};
  const delta = json.choices?.[0]?.delta?.content;
  if (typeof delta === "string" && delta)
    out.text = delta;
  if (json.choices?.[0]?.finish_reason === "length")
    out.truncated = true;
  if (json.usage)
    out.usage = {
      input: json.usage.prompt_tokens || json.usage.input_tokens || 0,
      output: json.usage.completion_tokens || json.usage.output_tokens || 0
    };
  if (json.error)
    out.error = json.error.message || String(json.error);
  return out;
};

export const extractChatToolCallArgs = (data: unknown): string => {
  const msg = (data as ChatResponse)?.choices?.[0]?.message;
  if (!msg) return "";
  const calls = msg.tool_calls;
  if (Array.isArray(calls) && calls.length > 0) {
    const args = calls[0]?.function?.arguments;
    if (typeof args === "string" && args.trim()) return args;
    if (args && typeof args === "object") return JSON.stringify(args);
  }
  if (msg.function_call?.arguments) {
    const args = msg.function_call.arguments;
    if (typeof args === "string" && args.trim()) return args;
    if (args && typeof args === "object") return JSON.stringify(args);
  }
  return "";
};

export const makeChatCompletionsProvider = ({ url, label, jsonSchema, tools: useToolsApi, extraBody, promptCacheKey }: ChatCompletionsProviderConfig): ProviderAdapter => ({
  toolUse: !!(jsonSchema || useToolsApi),
  retryable: new Set([408, 409, 429, 500, 502, 503, 504]),
  buildRequest({ sys, msgs, useTool, model, maxTokens, temperature, tool, apiKey, cacheKey }: BuildRequestParams): ProviderRequest {
    let system = sys;
    const body: Record<string, unknown> = {
      model,
      max_tokens: maxTokens
    };
    if (temperature !== undefined)
      body.temperature = temperature;
    if (useTool) {
      const t = tool as ToolDefinition;
      if (useToolsApi) {
        body.tools = [{
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: t.input_schema
          }
        }];
        body.tool_choice = { type: "function", function: { name: t.name } };
      } else if (jsonSchema) {
        body.response_format = {
          type: "json_schema",
          json_schema: { name: t.name, schema: t.input_schema, strict: false }
        };
      } else {
        body.response_format = { type: "json_object" };
        system += `

Respond ONLY with a single valid JSON object matching this schema (no prose, no markdown fences): ${JSON.stringify(t.input_schema)}`;
      }
    }
    body.messages = normalizeChatMessages(system, msgs);
    if (promptCacheKey && cacheKey)
      body.prompt_cache_key = cacheKey;
    if (extraBody && typeof extraBody === "object")
      Object.assign(body, extraBody);
    const resolvedUrl = typeof url === "function" ? url() : url;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey)
      headers.Authorization = `Bearer ${apiKey}`;
    return {
      url: resolvedUrl,
      headers,
      body
    };
  },
  logUsage(data: unknown, model: string): void {
    const d = data as ChatResponse;
    if (!d.usage)
      return;
    const u = d.usage;
    console.debug("[borrowed] usage", {
      model,
      input: u.prompt_tokens || 0,
      output: u.completion_tokens || 0,
      total: u.total_tokens || 0
    });
  },
  buildStreamRequest(params: BuildRequestParams): ProviderRequest {
    const request = this.buildRequest({ ...params, useTool: false, tool: null });
    request.body.stream = true;
    return request;
  },
  parseStreamEvent: parseChatStreamEvent,
  extract(data: unknown, useTool?: boolean): string {
    if (useTool && useToolsApi) {
      const args = extractChatToolCallArgs(data);
      if (args) return args;
    }
    const text = extractChatText(data);
    if (!text) {
      const reason = (data as ChatResponse).choices?.[0]?.finish_reason || "unknown";
      const detail = useTool && useToolsApi
        ? `${label} returned no tool call. Finish reason: ${reason}.`
        : `${label} returned an empty response. Finish reason: ${reason}.`;
      throw new BorrowedError("The page came back blank.", detail);
    }
    return text;
  }
});
