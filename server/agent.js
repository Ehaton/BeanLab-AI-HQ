// The HQ agent: Claude with a small set of tools over the Obsidian vault.
// Manual tool-use loop so every tool call can be streamed to the UI and logged as a receipt.
import Anthropic from "@anthropic-ai/sdk";
import { FOLDERS, isoDate } from "./vault.js";

export const MODEL = process.env.HQ_MODEL || "claude-opus-5-5";
const EFFORT = process.env.HQ_EFFORT || "medium";
const MAX_TURNS = Number(process.env.HQ_MAX_TOOL_TURNS || 12);

const SYSTEM = `You are the agent inside BeanLab HQ, a local-first headquarters for one person's homelab, projects, people, content and metrics.
Everything you know lives in an Obsidian vault of Markdown files. Use the tools to look things up before answering; do not guess at what the vault contains.

Vault layout:
- Projects/  one note per project (frontmatter: status, progress 0-100, due, area). Tasks are checkbox lines.
- People/    one note per person (frontmatter: org, role, next_action, follow_up, state).
- Decisions/ things waiting on the owner (frontmatter: status open|resolved|snoozed, kind, due).
- Signals/   saved content and ideas worth keeping (frontmatter: source, url, score, saved).
- Workflows/ scheduled automations; the note body is the instruction you follow when it runs.
- Runs/      receipts of past workflow runs.
- Daily/     YYYY-MM-DD daily notes with ## Plan, ## Log, ## Tasks.
- Metrics/metrics.csv  date,metric,value rows.

Conventions:
- Tasks use Obsidian Tasks syntax: "- [ ] text 📅 YYYY-MM-DD", "⏫" for high priority.
- Link notes with [[Note Name]] wikilinks so they show up in the graph.
- Prefer small edits (append, update fields) over rewriting whole notes. Never delete content you were not asked to remove.
- Be brief and concrete. When you change the vault, say which notes you touched.`;

// strict tools: schema-valid inputs; additionalProperties false + required.
export const TOOLS = [
  {
    name: "search_notes",
    description: "Full-text search across every note in the vault. Returns paths, names and excerpts.",
    input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "list_notes",
    description: "List notes in one vault folder with their frontmatter. Folder is one of Projects, People, Decisions, Signals, Workflows, Runs, Daily.",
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
].map((t) => ({ ...t, strict: true, eager_input_streaming: true }));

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
      const folder = Object.values(FOLDERS).find((f) => f.toLowerCase() === String(input.folder).toLowerCase());
      if (!folder) throw new Error(`unknown folder ${input.folder}`);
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
  constructor(vault, { client } = {}) {
    this.vault = vault;
    this.client = client || (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN ? new Anthropic() : null);
    this.conversations = new Map(); // id -> MessageParam[] (append-only, thinking blocks kept intact)
  }

  get enabled() {
    return !!this.client;
  }

  reset(id) {
    this.conversations.delete(id);
  }

  /**
   * Run one user turn. `emit` receives UI events:
   *   {type:"text", text} | {type:"tool", name, input} | {type:"tool_result", name, ok, summary}
   *   | {type:"done", stop_reason} | {type:"error", message}
   */
  async run({ conversationId = "default", message, emit = () => {}, context = "" }) {
    if (!this.client) throw new Error("ANTHROPIC_API_KEY is not set, so the agent is offline.");
    const messages = this.conversations.get(conversationId) || [];
    this.conversations.set(conversationId, messages);
    const today = isoDate(new Date());
    // Volatile details go in the user turn, not the system prompt, so the prefix stays cacheable.
    messages.push({ role: "user", content: `[today: ${today}${context ? ` · ${context}` : ""}]\n\n${message}` });

    const touched = new Set();
    let finalText = "";
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const stream = this.client.beta.messages.stream({
        model: MODEL,
        max_tokens: 64000,
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        thinking: { type: "adaptive" },
        output_config: { effort: EFFORT },
        tools: TOOLS,
        messages,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      stream.on("text", (delta) => emit({ type: "text", text: delta }));
      const response = await stream.finalMessage();
      messages.push({ role: "assistant", content: response.content });

      const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (text) finalText += (finalText ? "\n\n" : "") + text;

      if (response.stop_reason === "refusal") {
        emit({ type: "error", message: "The model declined this request." });
        break;
      }
      if (response.stop_reason === "max_tokens") {
        emit({ type: "error", message: "The response hit the output limit before finishing." });
        break;
      }
      if (response.stop_reason === "pause_turn") continue;
      if (response.stop_reason !== "tool_use") {
        emit({ type: "done", stop_reason: response.stop_reason, touched: [...touched] });
        return { text: finalText, touched: [...touched] };
      }

      const results = await Promise.all(
        response.content
          .filter((b) => b.type === "tool_use")
          .map(async (block) => {
            const tool = TOOLS.find((t) => t.name === block.name);
            emit({ type: "tool", name: block.name, input: block.input });
            const invalid = tool ? validateInput(tool, block.input) : `unknown tool ${block.name}`;
            if (invalid) {
              emit({ type: "tool_result", name: block.name, ok: false, summary: invalid });
              return { type: "tool_result", tool_use_id: block.id, content: `INVALID_INPUT: ${invalid}`, is_error: true };
            }
            try {
              const out = await runTool(this.vault, block.name, block.input);
              if (["write_note", "append_to_note", "update_fields", "add_task", "complete_task"].includes(block.name)) {
                touched.add(block.input.path || block.input.file || block.input.id || "Daily");
              }
              const json = JSON.stringify(out, null, 1);
              emit({ type: "tool_result", name: block.name, ok: true, summary: summarize(out) });
              return { type: "tool_result", tool_use_id: block.id, content: json.length > 60000 ? json.slice(0, 60000) + "\n…(truncated)" : json };
            } catch (err) {
              emit({ type: "tool_result", name: block.name, ok: false, summary: err.message });
              return { type: "tool_result", tool_use_id: block.id, content: `Error: ${err.message}`, is_error: true };
            }
          }),
      );
      messages.push({ role: "user", content: results });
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
