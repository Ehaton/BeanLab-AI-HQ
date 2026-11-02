// Model providers. Each one turns "conversation + tools" into one assistant step and keeps its own
// message format, so histories stay native (Anthropic thinking blocks are passed back untouched).
//
//   anthropic  Claude via the official SDK
//   nous       Nous Portal (OpenAI-compatible Chat Completions)
//   llamacpp   llama.cpp llama-server (OpenAI-compatible; needs --jinja for tool calls)
//   hermes     Hermes Agent's API server (OpenAI-compatible; the agent brings its own tools)
//
// A step returns { text, toolCalls: [{ id, name, input, parseError? }], stop }, where stop is one of
// "tool_use" | "end" | "max_tokens" | "refusal".
import Anthropic from "@anthropic-ai/sdk";

const ANTHROPIC_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"];
// Server-side fallbacks ("default" form) are not offered for Haiku.
const NO_FALLBACK = new Set(["claude-haiku-5-5"]);

export class AnthropicProvider {
  constructor({ id = "anthropic", label = "Claude", model = "claude-opus-5-5", effort = "medium", client } = {}) {
    Object.assign(this, { id, label, model, effort, kind: "anthropic", tools: true });
    this.client = client || new Anthropic();
  }

  async models() {
    return [...new Set([this.model, ...ANTHROPIC_MODELS])];
  }

  newConversation() {
    return { messages: [] };
  }

  pushUser(conv, text) {
    conv.messages.push({ role: "user", content: text });
  }

  async step(conv, { system, tools, model, onText }) {
    const useModel = model || this.model;
    const params = {
      model: useModel,
      max_tokens: 64000,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      thinking: { type: "adaptive" },
      output_config: { effort: this.effort },
      messages: conv.messages,
    };
    if (tools.length) params.tools = tools.map((t) => ({ ...t, strict: true, eager_input_streaming: true }));
    if (!NO_FALLBACK.has(useModel)) Object.assign(params, { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    const stream = this.client.beta.messages.stream(params);
    stream.on("text", onText);
    const response = await stream.finalMessage();
    conv.messages.push({ role: "assistant", content: response.content });
    const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    const toolCalls = response.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input }));
    const stop = { tool_use: "tool_use", max_tokens: "max_tokens", refusal: "refusal", pause_turn: "pause" }[response.stop_reason] || "end";
    return { text, toolCalls, stop };
  }

  pushToolResults(conv, results) {
    conv.messages.push({
      role: "user",
      content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })),
    });
  }
}

export class OpenAICompatProvider {
  constructor({ id, label, kind = "openai", baseURL, apiKey = "", model = "", tools = true, maxTokens = 8192, headers = {}, fetchImpl } = {}) {
    if (!baseURL) throw new Error(`${id}: baseURL is required`);
    Object.assign(this, { id, label, kind, model, tools, maxTokens, apiKey, headers });
    this.baseURL = normalizeBaseURL(baseURL);
    this.fetch = fetchImpl || globalThis.fetch;
  }

  authHeaders() {
    return { ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}), ...this.headers };
  }

  async models() {
    try {
      const res = await this.fetch(`${this.baseURL}/models`, { headers: this.authHeaders(), signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      const ids = (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
      return [...new Set([this.model, ...ids].filter(Boolean))];
    } catch {
      return this.model ? [this.model] : [];
    }
  }

  newConversation() {
    return { messages: [] };
  }

  pushUser(conv, text) {
    conv.messages.push({ role: "user", content: text });
  }

  async step(conv, { system, tools, model, onText }) {
    const body = {
      model: model || this.model || undefined,
      messages: [{ role: "system", content: system }, ...conv.messages],
      stream: true,
      max_tokens: this.maxTokens,
    };
    if (this.tools && tools.length) {
      body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
      body.tool_choice = "auto";
    }
    const res = await this.fetch(`${this.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...this.authHeaders() },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`${this.label} returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
    }

    let text = "";
    let finish = null;
    const calls = []; // index -> { id, name, args }
    const handle = (chunk) => {
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const d = choice.delta || choice.message || {};
      if (typeof d.content === "string" && d.content) { text += d.content; onText(d.content); }
      for (const tc of d.tool_calls || []) {
        const i = tc.index ?? calls.length;
        const c = (calls[i] ||= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    };

    if ((res.headers.get("content-type") || "").includes("application/json")) {
      handle(await res.json()); // server ignored stream:true
    } else {
      await readSSE(res.body, (data) => {
        if (data === "[DONE]") return;
        try { handle(JSON.parse(data)); } catch { /* keep-alive or partial noise */ }
      });
    }

    const toolCalls = calls.filter((c) => c && c.name).map((c, i) => {
      const id = c.id || `call_${Date.now().toString(36)}_${i}`;
      let input = null, parseError = null;
      try { input = c.args.trim() ? JSON.parse(c.args) : {}; } catch (e) { parseError = e.message; }
      return { id, name: c.name, input, parseError, rawArgs: c.args };
    });
    conv.messages.push({
      role: "assistant",
      content: text || null,
      ...(toolCalls.length ? { tool_calls: toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.rawArgs || "{}" } })) } : {}),
    });
    const stop = toolCalls.length ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end";
    return { text, toolCalls, stop };
  }

  pushToolResults(conv, results) {
    for (const r of results) conv.messages.push({ role: "tool", tool_call_id: r.id, content: r.content });
  }
}

export function normalizeBaseURL(url) {
  let u = String(url).trim().replace(/\/+$/, "");
  if (u.endsWith("/chat/completions")) u = u.slice(0, -"/chat/completions".length);
  if (!/\/v\d+$/.test(u)) u += "/v1";
  return u;
}

async function readSSE(body, onData) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const event = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
      const data = event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) onData(data);
    }
  }
  const tail = buf.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
  if (tail) onData(tail);
}

const bool = (v, d) => (v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v));

/** Build the provider registry from environment variables. Unconfigured providers are left out. */
export function loadProviders(env = process.env, overrides = {}) {
  const list = [];
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || overrides.anthropicClient) {
    list.push(new AnthropicProvider({ model: env.HQ_MODEL || env.ANTHROPIC_MODEL || "claude-opus-5-5", effort: env.HQ_EFFORT || "medium", client: overrides.anthropicClient }));
  }
  if (env.NOUS_API_KEY) {
    list.push(new OpenAICompatProvider({
      id: "nous", label: "Nous Portal", kind: "nous",
      baseURL: env.NOUS_BASE_URL || "https://inference-api.nousresearch.com/v1",
      apiKey: env.NOUS_API_KEY, model: env.NOUS_MODEL || "Hermes-4-70B",
      tools: bool(env.NOUS_TOOLS, true), maxTokens: Number(env.NOUS_MAX_TOKENS || 8192), fetchImpl: overrides.fetch,
    }));
  }
  if (env.LLAMACPP_BASE_URL) {
    list.push(new OpenAICompatProvider({
      id: "llamacpp", label: "llama.cpp", kind: "llamacpp",
      baseURL: env.LLAMACPP_BASE_URL, apiKey: env.LLAMACPP_API_KEY || "", model: env.LLAMACPP_MODEL || "",
      tools: bool(env.LLAMACPP_TOOLS, true), maxTokens: Number(env.LLAMACPP_MAX_TOKENS || 8192), fetchImpl: overrides.fetch,
    }));
  }
  if (env.HERMES_AGENT_BASE_URL) {
    list.push(new OpenAICompatProvider({
      id: "hermes", label: "Hermes Agent", kind: "hermes",
      baseURL: env.HERMES_AGENT_BASE_URL, apiKey: env.HERMES_AGENT_KEY || "", model: env.HERMES_AGENT_MODEL || "hermes-agent",
      // Hermes runs its own tool loop; by default HQ sends a vault snapshot instead of its tools.
      tools: bool(env.HERMES_AGENT_TOOLS, false), maxTokens: Number(env.HERMES_AGENT_MAX_TOKENS || 8192), fetchImpl: overrides.fetch,
    }));
  }
  const byId = new Map(list.map((p) => [p.id, p]));
  const defaultId = byId.has(env.HQ_PROVIDER) ? env.HQ_PROVIDER : list[0]?.id || null;
  return { list, byId, defaultId };
}
