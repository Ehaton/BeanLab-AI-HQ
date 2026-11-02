// The HQ agent: a model (Claude, Nous, llama.cpp or Hermes Agent) with a small set of tools over the vault.
// Manual tool-use loop so every tool call can be streamed to the UI and logged as a receipt.
import { FOLDERS, isoDate } from "./vault.js";
import { loadProviders } from "./providers.js";

const MAX_TURNS = Number(process.env.HQ_MAX_TOOL_TURNS || 12);

const SYSTEM = `You are the agent inside BeanLab HQ, a local-first headquarters for one person's homelab, projects, people, content and metrics.
Everything you know lives in an Obsidian vault of Markdown files. Use the tools to look things up before answering; do not guess at what the vault contains.

HQ's own notes (structured, created and maintained by HQ):
- ${FOLDERS.projects}/  one note per project (frontmatter: status, progress 0-100, due, area). Tasks are checkbox lines.
- ${FOLDERS.people}/    one note per person (frontmatter: org, role, next_action, follow_up, state).
- ${FOLDERS.decisions}/ things waiting on the owner (frontmatter: status open|resolved|snoozed, kind, due).
- ${FOLDERS.signals}/   saved content and ideas worth keeping (frontmatter: source, url, score, saved).
- ${FOLDERS.workflows}/ scheduled automations; the note body is the instruction you follow when it runs.
- ${FOLDERS.runs}/      receipts of past workflow runs.
- ${FOLDERS.daily}/     YYYY-MM-DD daily notes with ## Plan, ## Log, ## Tasks.
- ${FOLDERS.metrics}/metrics.csv  date,metric,value rows.

Everything else in the vault is the owner's own notes. Search and read them freely (search_notes, list_notes with any folder, read_note); only edit them when asked.

Conventions:
- Tasks use Obsidian Tasks syntax: "- [ ] text 📅 YYYY-MM-DD", "⏫" for high priority.
- Link notes with [[Note Name]] wikilinks so they show up in the graph.
- Prefer small edits (append, update fields) over rewriting whole notes. Never delete content you were not asked to remove.
- Be brief and concrete. When you change the vault, say which notes you touched.`;

const SNAPSHOT_SYSTEM = `You are answering from inside BeanLab HQ, a local-first headquarters backed by an Obsidian vault.
In this mode you cannot read or edit the vault directly. Each message includes a snapshot of the relevant
vault state (today's plan, open tasks, open decisions, follow-ups due). Answer from it, and when the owner
should change something, say exactly which note and what to write. Tasks use "- [ ] text 📅 YYYY-MM-DD".`;

// strict tools: schema-valid inputs; additionalProperties false + required.
export const TOOLS = [
  {
    name: "search_notes",
    description: "Full-text search across every note in the vault. Returns paths, names and excerpts.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "list_notes",
    description: "List notes in a vault folder with their frontmatter. Use an HQ folder name (Projects, People, Decisions, Signals, Workflows, Runs, Daily) or any folder path in the vault.",
    input_schema: { type: "object", properties: { folder: { type: "string" } }, required: ["folder"], additionalProperties: false },
  },
  {
    name: "read_note",
    description: "Read one note (frontmatter and body) by vault-relative path, e.g. 'Projects/Proxmox Upgrade.md'.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
  },
  {
    name: "write_note",
    description: "Create a note, or replace an existing note's full content. Include frontmatter if the folder uses it. Use append_to_note for additions.",
    input_schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"], additionalProperties: false },
  },
  {
    name: "append_to_note",
    description: "Append Markdown text to the end of a note (creates it if missing).",
    input_schema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } }, required: ["path", "text"], additionalProperties: false },
  },
  {
    name: "update_fields",
    description: "Set frontmatter fields on a note. Numeric strings are stored as numbers; an empty value clears the field.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        fields: {
          type: "array",
          items: { type: "object", properties: { key: { type: "string" }, value: { type: "string" } }, required: ["key", "value"], additionalProperties: false },
        },
      },
      required: ["path", "fields"],
      additionalProperties: false,
    },
  },
  {
    name: "list_tasks",
    description: "List open checkbox tasks across the vault, with ids, due dates and priority. Set include_done to also see finished tasks.",
    input_schema: { type: "object", properties: { include_done: { type: "boolean" } }, required: [], additionalProperties: false },
  },
  {
    name: "add_task",
    description: "Add a checkbox task. Defaults to today's daily note; pass file to add it to a project or person note.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string" },
        file: { type: "string" },
        due: { type: "string", description: "YYYY-MM-DD" },
        priority: { type: "string", enum: ["normal", "high"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "complete_task",
    description: "Mark a task done by its id (as returned by list_tasks, e.g. 'Projects/Foo.md#12').",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "record_metric",
    description: "Record one metric value for a date (default today) in Metrics/metrics.csv.",
    input_schema: {
      type: "object",
      properties: { metric: { type: "string" }, value: { type: "number" }, date: { type: "string" } },
      required: ["metric", "value"],
      additionalProperties: false,
    },
  },
];

// Eager input streaming means the server no longer validates inputs: check them ourselves.
export function validateInput(tool, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "input must be an object";
  const { properties, required } = tool.input_schema;
  for (const key of required) if (input[key] === undefined) return `missing required field "${key}"`;
  for (const [key, val] of Object.entries(input)) {
    const spec = properties[key];
    if (!spec) return `unknown field "${key}"`;
    const types = Array.isArray(spec.type) ? spec.type : [spec.type];
    const actual = Array.isArray(val) ? "array" : typeof val;
    if (!types.includes(actual)) return `field "${key}" must be ${types.join(" or ")}`;
    if (spec.enum && !spec.enum.includes(val)) return `field "${key}" must be one of ${spec.enum.join(", ")}`;
  }
  return null;
}

async function runTool(vault, name, input) {
  switch (name) {
    case "search_notes":
      return vault.search(input.query);
    case "list_notes": {
      // HQ folder names ("Projects") map to their real location; anything else is a vault folder path.
      const want = String(input.folder).replace(/^\/+|\/+$/g, "");
      const folder = Object.entries(FOLDERS).find(([k, f]) => [k, f.split("/").pop(), f].some((x) => x.toLowerCase() === want.toLowerCase()))?.[1] || want;
      if (folder.split("/").some((seg) => seg === ".." || seg.startsWith("."))) throw new Error("folder must be inside the vault");
      const notes = await vault.listNotes(folder);
      return notes.slice(-60).map((n) => ({ path: n.path, name: n.name, ...n.data }));
    }
    case "read_note": {
      const n = await vault.read(input.path);
      return { path: n.path, frontmatter: n.data, body: n.body };
    }
    case "write_note":
      return { written: await vault.write(input.path, input.content) };
    case "append_to_note":
      return { appended: await vault.append(input.path, input.text) };
    case "update_fields": {
      const patch = {};
      for (const f of input.fields) {
        if (!f || typeof f.key !== "string" || !/^[\w-]+$/.test(f.key)) throw new Error("field keys must be simple words");
        const v = String(f.value ?? "");
        patch[f.key] = v === "" ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
      }
      const n = await vault.updateData(input.path, patch);
      return { path: n.path, frontmatter: n.data };
    }
    case "list_tasks":
      return vault.listTasks({ includeDone: !!input.include_done });
    case "add_task":
      return vault.addTask(input.text, input);
    case "complete_task":
      return vault.setTaskDone(input.id, true);
    case "record_metric":
      await vault.recordMetric(input.metric, input.value, input.date);
      return { ok: true };
    default:
      throw new Error(`unknown tool ${name}`);
  }
}

export class Agent {
  /**
   * @param {import("./vault.js").Vault} vault
   * @param {{ providers?: ReturnType<typeof loadProviders>, client?: object }} [opts]
   *   `client` is a shortcut for tests: an Anthropic-shaped client used as the only provider.
   */
  constructor(vault, { providers, client } = {}) {
    this.vault = vault;
    this.providers = providers || (client ? loadProviders({}, { anthropicClient: client }) : loadProviders());
    this.conversations = new Map(); // id -> { provider, state } ; provider-native history, append-only
  }

  get enabled() {
    return this.providers.list.length > 0;
  }

  describe() {
    return this.providers.list.map((p) => ({ id: p.id, label: p.label, kind: p.kind, model: p.model, tools: p.tools, default: p.id === this.providers.defaultId }));
  }

  provider(id) {
    return this.providers.byId.get(id || this.providers.defaultId) || null;
  }

  reset(id) {
    this.conversations.delete(id);
  }

  async snapshot() {
    const today = isoDate(new Date());
    const [tasks, decisions, people] = await Promise.all([
      this.vault.listTasks(),
      this.vault.listNotes(FOLDERS.decisions),
      this.vault.listNotes(FOLDERS.people),
    ]);
    const plan = tasks.filter((t) => t.file === `${FOLDERS.daily}/${today}.md`);
    const open = tasks.filter((t) => !t.file.startsWith(FOLDERS.daily + "/"))
      .sort((a, b) => String(a.due || "9999").localeCompare(String(b.due || "9999"))).slice(0, 30);
    const fmt = (t) => `- ${t.text}${t.due ? ` (due ${t.due})` : ""}${t.priority === "high" ? " [high]" : ""} — ${t.note}`;
    const dec = decisions.filter((n) => (n.data.status || "open") === "open").map((n) => `- ${n.name}${n.data.due ? ` (due ${n.data.due})` : ""}`);
    const due = people.filter((n) => n.data.follow_up && n.data.follow_up <= today).map((n) => `- ${n.name}: ${n.data.next_action || "follow up"} (${n.data.follow_up})`);
    return [
      "## Vault snapshot",
      `Today's plan:\n${plan.map(fmt).join("\n") || "- (empty)"}`,
      `Open tasks:\n${open.map(fmt).join("\n") || "- (none)"}`,
      `Open decisions:\n${dec.join("\n") || "- (none)"}`,
      `Follow-ups due:\n${due.join("\n") || "- (none)"}`,
    ].join("\n\n");
  }

  /**
   * Run one user turn. `emit` receives UI events:
   *   {type:"start", provider, model} | {type:"text", text} | {type:"tool", name, input}
   *   | {type:"tool_result", name, ok, summary} | {type:"done", stop_reason, touched} | {type:"error", message}
   */
  async run({ conversationId = "default", providerId, model, message, emit = () => {}, context = "" }) {
    const provider = this.provider(providerId);
    if (!provider) throw new Error(providerId ? `Unknown or unconfigured provider "${providerId}".` : "No model provider is configured. Set ANTHROPIC_API_KEY, NOUS_API_KEY, LLAMACPP_BASE_URL or HERMES_AGENT_BASE_URL.");
    let conv = this.conversations.get(conversationId);
    if (!conv || conv.provider !== provider.id) {
      conv = { provider: provider.id, state: provider.newConversation() };
      this.conversations.set(conversationId, conv);
    }
    const useTools = provider.tools;
    const today = isoDate(new Date());
    // Volatile details go in the user turn, not the system prompt, so the prefix stays cacheable.
    let userText = `[today: ${today}${context ? ` · ${context}` : ""}]\n\n${message}`;
    if (!useTools) userText += `\n\n${await this.snapshot()}`;
    provider.pushUser(conv.state, userText);
    emit({ type: "start", provider: provider.id, model: model || provider.model });

    const touched = new Set();
    let finalText = "";
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const step = await provider.step(conv.state, {
        system: useTools ? SYSTEM : SNAPSHOT_SYSTEM,
        tools: useTools ? TOOLS : [],
        model,
        onText: (delta) => emit({ type: "text", text: delta }),
      });
      if (step.text) finalText += (finalText ? "\n\n" : "") + step.text;

      if (step.stop === "refusal") {
        emit({ type: "error", message: "The model declined this request." });
        break;
      }
      if (step.stop === "max_tokens") {
        emit({ type: "error", message: "The response hit the output limit before finishing." });
        break;
      }
      if (step.stop === "pause") continue;
      if (step.stop !== "tool_use") {
        emit({ type: "done", stop_reason: "end_turn", touched: [...touched] });
        return { text: finalText, touched: [...touched] };
      }

      const results = await Promise.all(step.toolCalls.map(async (call) => {
        const tool = TOOLS.find((t) => t.name === call.name);
        emit({ type: "tool", name: call.name, input: call.input || {} });
        const invalid = call.parseError ? `arguments were not valid JSON (${call.parseError})` : tool ? validateInput(tool, call.input) : `unknown tool ${call.name}`;
        if (invalid) {
          emit({ type: "tool_result", name: call.name, ok: false, summary: invalid });
          return { id: call.id, content: `INVALID_INPUT: ${invalid}`, isError: true };
        }
        try {
          const out = await runTool(this.vault, call.name, call.input);
          if (["write_note", "append_to_note", "update_fields", "add_task", "complete_task"].includes(call.name)) {
            touched.add(call.input.path || call.input.file || call.input.id || "Daily");
          }
          const json = JSON.stringify(out, null, 1);
          emit({ type: "tool_result", name: call.name, ok: true, summary: summarize(out) });
          return { id: call.id, content: json.length > 60000 ? json.slice(0, 60000) + "\n…(truncated)" : json };
        } catch (err) {
          emit({ type: "tool_result", name: call.name, ok: false, summary: err.message });
          return { id: call.id, content: `Error: ${err.message}`, isError: true };
        }
      }));
      provider.pushToolResults(conv.state, results);
    }
    emit({ type: "done", stop_reason: "turn_limit", touched: [...touched] });
    return { text: finalText, touched: [...touched] };
  }
}

function summarize(out) {
  if (Array.isArray(out)) return `${out.length} result${out.length === 1 ? "" : "s"}`;
  if (out && typeof out === "object") {
    const v = out.written || out.appended || out.path || out.file;
    if (v) return String(v);
    if (out.text) return out.text;
  }
  return "ok";
}
