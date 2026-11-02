import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Vault, parseFrontmatter, stringifyFrontmatter, parseTaskLine } from "../server/vault.js";
import { Agent, TOOLS, validateInput } from "../server/agent.js";
import { parseDays, nextRun } from "../server/scheduler.js";

async function tmpVault() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hq-"));
  await fs.cp(new URL("../vault", import.meta.url), dir, { recursive: true });
  return new Vault(dir);
}

test("frontmatter round-trips", () => {
  const raw = `---\nstatus: active\nprogress: 40\ntags: [a, b]\nschedule: "07:45"\nenabled: false\n---\n# Body\n`;
  const { data, body } = parseFrontmatter(raw);
  assert.deepEqual(data, { status: "active", progress: 40, tags: ["a", "b"], schedule: "07:45", enabled: false });
  assert.equal(body, "# Body\n");
  assert.deepEqual(parseFrontmatter(stringifyFrontmatter(data, body)).data, data);
});

test("task lines parse Obsidian Tasks syntax", () => {
  assert.deepEqual(parseTaskLine("- [ ] Ship it ⏫ 📅 2026-11-03"), { text: "Ship it", done: false, due: "2026-11-03", doneOn: null, priority: "high" });
  assert.equal(parseTaskLine("- [x] Done ✅ 2026-11-01").done, true);
  assert.equal(parseTaskLine("not a task"), null);
});

test("paths cannot escape the vault or reach hidden folders", async () => {
  const v = await tmpVault();
  assert.throws(() => v.resolve("../package.json"), /escapes/);
  assert.throws(() => v.resolve("Projects/../../x"), /escapes/);
  assert.ok(v.resolve("/etc/passwd").startsWith(v.root)); // absolute paths are re-rooted inside the vault
  assert.throws(() => v.resolve(".obsidian/app.json"), /hidden/);
  assert.ok(v.resolve("Projects/New").endsWith(path.join("Projects", "New.md")));
});

test("tasks can be listed, added and completed", async () => {
  const v = await tmpVault();
  const before = await v.listTasks();
  assert.ok(before.length > 5);
  const { file } = await v.addTask("Test the restore", { file: "Projects/Backups 3-2-1.md", due: "2026-12-01", priority: "high" });
  const added = (await v.listTasks()).find((t) => t.text === "Test the restore");
  assert.equal(added.file, file);
  assert.equal(added.priority, "high");
  await v.setTaskDone(added.id, true);
  assert.equal((await v.listTasks()).some((t) => t.text === "Test the restore"), false);
  assert.match(await fs.readFile(v.resolve(file), "utf8"), /- \[x\] Test the restore ⏫ 📅 2026-12-01 ✅ \d{4}-\d{2}-\d{2}/);
});

test("graph links wikilinks between notes", async () => {
  const g = await (await tmpVault()).graph();
  assert.ok(g.links.some((l) => l.source === "People/Sam Ortiz.md" && l.target === "Projects/Proxmox 9 Upgrade.md"));
});

test("schedules", () => {
  assert.deepEqual(parseDays("weekdays"), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays("mon, fri"), [1, 5]);
  const n = nextRun({ enabled: true, schedule: "07:45", days: "weekdays" }, new Date(2026, 10, 7, 9, 0)); // Sat
  assert.equal(n.getDay(), 1);
  assert.equal(n.getHours(), 7);
  assert.equal(nextRun({ enabled: false, schedule: "07:45" }), null);
});

test("tool input validation", () => {
  const add = TOOLS.find((t) => t.name === "add_task");
  assert.equal(validateInput(add, { text: "x" }), null);
  assert.match(validateInput(add, {}), /missing/);
  assert.match(validateInput(add, { text: "x", priority: "urgent" }), /one of/);
  assert.match(validateInput(add, { text: "x", nope: 1 }), /unknown/);
});

// A fake client returning the same shapes as the SDK's beta.messages.stream().finalMessage().
function fakeClient(responses) {
  const calls = [];
  return {
    calls,
    beta: { messages: { stream(params) {
      calls.push(structuredClone(params));
      const msg = responses.shift();
      const handlers = {};
      return {
        on(ev, fn) { handlers[ev] = fn; return this; },
        async finalMessage() { for (const b of msg.content) if (b.type === "text") handlers.text?.(b.text); return msg; },
      };
    } } },
  };
}

test("agent runs tools, writes the vault and keeps history append-only", async () => {
  const v = await tmpVault();
  const client = fakeClient([
    { stop_reason: "tool_use", content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "t1", name: "add_task", input: { text: "Call Sam", file: "People/Sam Ortiz.md" } },
      { type: "tool_use", id: "t2", name: "read_note", input: { path: "../secrets" } },
    ] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Added the task." }] },
  ]);
  const agent = new Agent(v, { client });
  const events = [];
  const res = await agent.run({ message: "remind me to call Sam", emit: (e) => events.push(e) });
  assert.equal(res.text, "Added the task.");
  assert.deepEqual(res.touched, ["People/Sam Ortiz.md"]);
  assert.match(await fs.readFile(v.resolve("People/Sam Ortiz.md"), "utf8"), /- \[ \] Call Sam/);
  // Second request carried the assistant turn unchanged (thinking block included) and both results in one user message.
  const second = client.calls[1];
  assert.equal(second.model, "claude-opus-5-5");
  assert.deepEqual(second.thinking, { type: "adaptive" });
  assert.equal(second.fallbacks, "default");
  const [, assistant, results] = second.messages;
  assert.equal(assistant.content[0].type, "thinking");
  assert.equal(results.content.length, 2);
  assert.equal(results.content[1].is_error, true);
  assert.match(results.content[1].content, /escapes/);
  assert.ok(events.some((e) => e.type === "tool" && e.name === "add_task"));
  assert.ok(events.some((e) => e.type === "done"));
});

test("agent stops on refusal without running tools", async () => {
  const v = await tmpVault();
  const agent = new Agent(v, { client: fakeClient([{ stop_reason: "refusal", content: [] }]) });
  const events = [];
  await agent.run({ message: "x", emit: (e) => events.push(e) });
  assert.ok(events.some((e) => e.type === "error" && /declined/.test(e.message)));
});

// ---- OpenAI-compatible providers (Nous, llama.cpp, Hermes Agent) ----
import { OpenAICompatProvider, loadProviders, normalizeBaseURL } from "../server/providers.js";

function sseResponse(chunks) {
  const body = chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
function fakeFetch(turns) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "qwen3.8:27b" }, { id: "other" }] });
    return sseResponse(turns.shift());
  };
  fn.calls = calls;
  return fn;
}

test("base URLs are normalised to /v1", () => {
  assert.equal(normalizeBaseURL("https://llama.your-tailnet.ts.net"), "https://llama.your-tailnet.ts.net/v1");
  assert.equal(normalizeBaseURL("http://h:8642/v1/"), "http://h:8642/v1");
  assert.equal(normalizeBaseURL("http://h/v1/chat/completions"), "http://h/v1");
});

test("providers load from env, unconfigured ones are skipped", () => {
  const r = loadProviders({ LLAMACPP_BASE_URL: "http://llama", HERMES_AGENT_BASE_URL: "http://hermes:8642", HQ_PROVIDER: "hermes" });
  assert.deepEqual(r.list.map((p) => p.id), ["llamacpp", "hermes"]);
  assert.equal(r.defaultId, "hermes");
  assert.equal(r.byId.get("hermes").tools, false);
  assert.equal(r.byId.get("llamacpp").tools, true);
  assert.equal(loadProviders({}).defaultId, null);
});

test("llama.cpp provider: streamed tool call, tool result, final answer", async () => {
  const v = await tmpVault();
  const fetch = fakeFetch([
    [
      { choices: [{ delta: { role: "assistant", content: "Let me add that. " } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "add_task", arguments: '{"text":"Swap UPS bat' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tery","due":"2026-11-10"}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      "[DONE]",
    ],
    [
      { choices: [{ delta: { content: "Done: added to today's note." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      "[DONE]",
    ],
  ]);
  const providers = loadProviders({ LLAMACPP_BASE_URL: "https://llama.example", LLAMACPP_API_KEY: "k", LLAMACPP_MODEL: "qwen3.8:27b" }, { fetch });
  const agent = new Agent(v, { providers });
  const events = [];
  const res = await agent.run({ message: "remind me to swap the UPS battery", emit: (e) => events.push(e) });
  assert.equal(res.text, "Let me add that. \n\nDone: added to today's note.");
  assert.equal((await v.listTasks()).find((t) => t.text === "Swap UPS battery").due, "2026-11-10");
  const [first, second] = fetch.calls;
  assert.equal(first.url, "https://llama.example/v1/chat/completions");
  assert.equal(first.init.headers.authorization, "Bearer k");
  assert.equal(first.body.model, "qwen3.8:27b");
  assert.equal(first.body.messages[0].role, "system");
  assert.ok(first.body.tools.some((t) => t.function.name === "add_task"));
  // History: system, user, assistant with tool_calls, tool result.
  const roles = second.body.messages.map((m) => m.role);
  assert.deepEqual(roles, ["system", "user", "assistant", "tool"]);
  assert.equal(second.body.messages[2].tool_calls[0].function.name, "add_task");
  assert.equal(second.body.messages[3].tool_call_id, "c1");
  assert.ok(events.some((e) => e.type === "start" && e.provider === "llamacpp"));
});

test("bad tool JSON from a local model comes back as a tool error, not a crash", async () => {
  const v = await tmpVault();
  const fetch = fakeFetch([
    [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "add_task", arguments: "{oops" } }] }, finish_reason: "tool_calls" }] }, "[DONE]"],
    [{ choices: [{ delta: { content: "Sorry." }, finish_reason: "stop" }] }, "[DONE]"],
  ]);
  const agent = new Agent(v, { providers: loadProviders({ LLAMACPP_BASE_URL: "http://l" }, { fetch }) });
  await agent.run({ message: "x" });
  const toolMsg = fetch.calls[1].body.messages.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /INVALID_INPUT: arguments were not valid JSON/);
});

test("Hermes Agent gets a vault snapshot and no HQ tools", async () => {
  const v = await tmpVault();
  const fetch = fakeFetch([[{ choices: [{ delta: { content: "You have 2 decisions open." }, finish_reason: "stop" }] }, "[DONE]"]]);
  const agent = new Agent(v, { providers: loadProviders({ HERMES_AGENT_BASE_URL: "https://hermes-gateway.example:8642", HERMES_AGENT_KEY: "s" }, { fetch }) });
  const res = await agent.run({ message: "what needs me?" });
  assert.equal(res.text, "You have 2 decisions open.");
  const body = fetch.calls[0].body;
  assert.equal(body.tools, undefined);
  assert.equal(body.model, "hermes-agent");
  assert.match(body.messages[1].content, /## Vault snapshot[\s\S]*Pick an offsite backup target/);
});

test("model list comes from /v1/models", async () => {
  const p = new OpenAICompatProvider({ id: "llamacpp", label: "llama.cpp", baseURL: "http://l", model: "qwen3.8:27b", fetchImpl: fakeFetch([]) });
  assert.deepEqual(await p.models(), ["qwen3.8:27b", "other"]);
});

test("switching provider starts a fresh conversation", async () => {
  const v = await tmpVault();
  const fetch = fakeFetch([
    [{ choices: [{ delta: { content: "a" }, finish_reason: "stop" }] }, "[DONE]"],
    [{ choices: [{ delta: { content: "b" }, finish_reason: "stop" }] }, "[DONE]"],
  ]);
  const agent = new Agent(v, { providers: loadProviders({ LLAMACPP_BASE_URL: "http://l", NOUS_API_KEY: "n" }, { fetch }) });
  await agent.run({ conversationId: "c", providerId: "llamacpp", message: "one" });
  await agent.run({ conversationId: "c", providerId: "nous", message: "two" });
  assert.equal(fetch.calls[1].url, "https://inference-api.nousresearch.com/v1/chat/completions");
  assert.equal(fetch.calls[1].body.messages.length, 2); // system + new user only
});

// ---- Vault sources: Obsidian REST API (live) with LiveSync CouchDB fallback ----
import { VaultMirror, ReadOnlyError } from "../server/mirror.js";
import { ObsidianRestSource, LiveSyncSource, EncryptedVaultError, FolderSource } from "../server/sources.js";

// Minimal Obsidian Local REST API: GET /, GET /vault/<dir>/, GET|PUT /vault/<file>
function fakeObsidian(files) {
  const state = { up: true, puts: [] };
  const fetch = async (url, init = {}) => {
    if (!state.up) throw new TypeError("fetch failed");
    const u = new URL(url);
    if (init.headers?.authorization !== "Bearer ok") return new Response("{}", { status: 401 });
    if (u.pathname === "/") return Response.json({ status: "OK", authenticated: true });
    if (u.pathname === "/search/") return new Response("[]", { status: 400 });
    const p = decodeURIComponent(u.pathname.replace(/^\/vault\/?/, ""));
    if (init.method === "PUT") { files[p] = { content: init.body, mtime: Date.now() }; state.puts.push(p); return new Response(null, { status: 204 }); }
    if (init.method === "DELETE") { delete files[p]; (state.deletes ||= []).push(p); return new Response(null, { status: 204 }); }
    if (p === "" || p.endsWith("/")) {
      const names = new Set();
      for (const f of Object.keys(files)) if (f.startsWith(p)) { const rest = f.slice(p.length); names.add(rest.includes("/") ? rest.split("/")[0] + "/" : rest); }
      return Response.json({ files: [...names] });
    }
    const f = files[p];
    return f ? Response.json({ content: f.content, stat: { mtime: f.mtime } }) : new Response("{}", { status: 404 });
  };
  return { fetch, files, state };
}

// Minimal CouchDB holding a LiveSync database.
function fakeCouch(docs) {
  const state = { up: true };
  const fetch = async (url, init = {}) => {
    if (!state.up) throw new TypeError("fetch failed");
    const u = new URL(url);
    if (!String(init.headers?.authorization).startsWith("Basic ")) return new Response("{}", { status: 401 });
    if (u.pathname === "/vaultdb") return Response.json({ doc_count: docs.length });
    if (u.pathname === "/vaultdb/_changes") {
      const since = Number(u.searchParams.get("since") || 0);
      const rows = docs.map((d, i) => ({ seq: i + 1, id: d._id, doc: d, deleted: d._deleted })).filter((r) => r.seq > since);
      return Response.json({ results: rows, last_seq: docs.length });
    }
    if (u.pathname === "/vaultdb/_all_docs") {
      const { keys } = JSON.parse(init.body);
      return Response.json({ rows: keys.map((k) => ({ key: k, doc: docs.find((d) => d._id === k) })) });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch, docs, state };
}

const liveSyncDocs = () => [
  { _id: "h:a1", type: "leaf", data: "---\nstatus: active\n---\n# Phone edit\n" },
  { _id: "h:a2", type: "leaf", data: "- [ ] Written on the iPhone 📅 2026-11-03\n" },
  { _id: "projects/phone edit.md", path: "Projects/Phone Edit.md", type: "plain", children: ["h:a1", "h:a2"], mtime: 1762000000000, ctime: 1, size: 10 },
  { _id: "h:b1", type: "leaf", data: Buffer.from("date,metric,value\n2026-11-01,Services up,24\n").toString("base64") },
  { _id: "metrics/metrics.csv", path: "Metrics/metrics.csv", type: "newnote", children: ["h:b1"], mtime: 1762000000000 },
  { _id: "i:.obsidian/app.json", path: ".obsidian/app.json", type: "plain", children: [] },
  { _id: "h:c1", type: "leaf", data: "x" },
  { _id: "attachments/pic.png", path: "attachments/pic.png", type: "newnote", children: ["h:c1"], mtime: 1 },
];

async function mirrorSetup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hq-mirror-"));
  const obs = fakeObsidian({ "Projects/Laptop.md": { content: "# Laptop\n\n- [ ] From the laptop\n", mtime: 1762000000000 }, "Daily/2026-11-02.md": { content: "# 2026-11-02\n\n## Plan\n", mtime: 1762000000000 } });
  const couch = fakeCouch(liveSyncDocs());
  const mirror = new VaultMirror({
    dir,
    primary: new ObsidianRestSource({ baseURL: "https://bean-laptop.example:27124", apiKey: "ok", fetchImpl: obs.fetch }),
    fallback: new LiveSyncSource({ url: "http://127.0.0.1:5984", db: "vaultdb", user: "hq", password: "pw", fetchImpl: couch.fetch }),
    log: () => {},
  });
  await mirror.load();
  return { dir, obs, couch, mirror, vault: new Vault(dir, { guard: mirror }) };
}

test("mirror reads the live vault from the Obsidian API and writes go to the laptop first", async () => {
  const { obs, mirror, vault } = await mirrorSetup();
  const s = await mirror.sync();
  assert.equal(s.mode, "live");
  assert.equal(s.writable, true);
  assert.deepEqual((await vault.listFiles()).sort(), ["Daily/2026-11-02.md", "Projects/Laptop.md"]);
  await vault.addTask("Added from HQ", { file: "Projects/Laptop.md" });
  assert.deepEqual(obs.state.puts, ["Projects/Laptop.md"]);
  assert.match(obs.files["Projects/Laptop.md"].content, /- \[ \] From the laptop\n- \[ \] Added from HQ/);
  // A laptop-side edit made between syncs is not clobbered: prepare() re-reads before modifying.
  obs.files["Projects/Laptop.md"].content += "- [ ] Edited in Obsidian meanwhile\n";
  await vault.addTask("Second HQ task", { file: "Projects/Laptop.md" });
  assert.match(obs.files["Projects/Laptop.md"].content, /meanwhile\n- \[ \] Second HQ task/);
});

test("laptop offline: mirror switches to the LiveSync copy and blocks writes", async () => {
  const { obs, mirror, vault } = await mirrorSetup();
  await mirror.sync();
  obs.state.up = false;
  const s = await mirror.sync();
  assert.equal(s.mode, "fallback");
  assert.equal(s.writable, false);
  assert.match(s.lastError, /Obsidian/);
  const phone = await vault.read("Projects/Phone Edit.md");
  assert.equal(phone.data.status, "active");
  assert.match(phone.body, /Written on the iPhone/);
  assert.match((await vault.read("Metrics/metrics.csv")).raw, /Services up,24/); // base64 "newnote" decoded
  assert.equal(await vault.exists("attachments/pic.png"), false); // only .md/.csv mirrored
  await assert.rejects(vault.addTask("nope", { file: "Projects/Laptop.md" }), ReadOnlyError);
  // Laptop back: live again, writable again.
  obs.state.up = true;
  assert.equal((await mirror.sync()).mode, "live");
});

test("nothing reachable: serve the last copy read-only", async () => {
  const { obs, couch, mirror, vault } = await mirrorSetup();
  await mirror.sync();
  obs.state.up = false;
  couch.state.up = false;
  const s = await mirror.sync();
  assert.equal(s.mode, "cache");
  assert.ok((await vault.listFiles()).includes("Projects/Laptop.md"));
  await assert.rejects(vault.write("Projects/New.md", "x"), ReadOnlyError);
});

test("LiveSync: incremental changes, deletions, encrypted databases are refused", async () => {
  const couch = fakeCouch(liveSyncDocs());
  const src = new LiveSyncSource({ url: "http://c", db: "vaultdb", user: "u", password: "p", fetchImpl: couch.fetch });
  const first = await src.changes("0");
  assert.deepEqual(first.files.map((f) => f.rel).sort(), ["Metrics/metrics.csv", "Projects/Phone Edit.md"]);
  couch.docs.push({ _id: "projects/phone edit.md", path: "Projects/Phone Edit.md", type: "plain", children: [], deleted: true, mtime: 2 });
  const next = await src.changes(String(first.seq));
  assert.deepEqual(next.files, [{ rel: "Projects/Phone Edit.md", deleted: true, mtime: 2 }]);
  const enc = fakeCouch([{ _id: "h:+x1", type: "leaf", data: "%~garbled" }, { _id: "f:abc", path: "Secret.md", type: "plain", children: ["h:+x1"], mtime: 1 }]);
  await assert.rejects(new LiveSyncSource({ url: "http://c", db: "vaultdb", user: "u", password: "p", fetchImpl: enc.fetch }).changes("0"), EncryptedVaultError);
});

test("agent can list any vault folder, not just HQ's", async () => {
  const v = await tmpVault();
  await v.write("Notes/Homelab/Router.md", "---\nhost: networkbean\n---\n# Router\n");
  const client = fakeClient([
    { stop_reason: "tool_use", content: [
      { type: "tool_use", id: "t1", name: "list_notes", input: { folder: "Notes/Homelab" } },
      { type: "tool_use", id: "t2", name: "list_notes", input: { folder: "../etc" } },
    ] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] },
  ]);
  await new Agent(v, { client }).run({ message: "x" });
  const results = client.calls[1].messages.at(-1).content;
  assert.match(results[0].content, /Router/);
  assert.equal(results[1].is_error, true);
});

test("HQ_HOME puts HQ's folders under one prefix", async () => {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, ["-e", "import('./server/vault.js').then(m => console.log(JSON.stringify(m.FOLDERS)))"], { env: { ...process.env, HQ_HOME: "BeanLab HQ/" }, cwd: new URL("..", import.meta.url) }).toString();
  const f = JSON.parse(out);
  assert.equal(f.daily, "BeanLab HQ/Daily");
  assert.equal(f.projects, "BeanLab HQ/Projects");
});

test("folder share fallback: used before LiveSync, read-only, unmounted share is skipped", async () => {
  const { dir, obs, couch, mirror: _m } = await mirrorSetup();
  const share = await fs.mkdtemp(path.join(os.tmpdir(), "hq-share-"));
  await fs.mkdir(path.join(share, "06-Areas"), { recursive: true });
  await fs.writeFile(path.join(share, "06-Areas", "Router.md"), "# Router\n\n- [ ] Update firmware\n");
  await fs.mkdir(path.join(share, ".obsidian"));
  await fs.writeFile(path.join(share, ".obsidian", "app.json"), "{}");
  const mk = (shareDir) => new VaultMirror({
    dir,
    primary: _m.primary,
    fallbacks: [new FolderSource({ dir: shareDir, label: "Vault share (SMB)" }), _m.fallback],
    log: () => {},
  });
  obs.state.up = false;
  const m = mk(share);
  const vault = new Vault(dir, { guard: m });
  const s = await m.sync();
  assert.equal(s.mode, "fallback");
  assert.equal(s.source, "Vault share (SMB)");
  assert.deepEqual(await vault.listFiles(), ["06-Areas/Router.md"]); // only what the share has; no .obsidian
  await assert.rejects(vault.write("x.md", "y"), ReadOnlyError);
  // An empty mount point (share not mounted) is skipped in favour of LiveSync.
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), "hq-empty-"));
  const s2 = await mk(empty).sync();
  assert.equal(s2.mode, "fallback");
  assert.match(s2.source, /LiveSync/);
  assert.match(s2.lastError, /empty \(not mounted\?\)/);
  couch.state.up = false;
});

test("writable vault share: HQ keeps writing while the laptop is away, and deletes go to the real vault", async () => {
  const { dir, obs, mirror: base } = await mirrorSetup();
  const share = await fs.mkdtemp(path.join(os.tmpdir(), "hq-share-rw-"));
  await fs.mkdir(path.join(share, "Projects"), { recursive: true });
  await fs.writeFile(path.join(share, "Projects", "Laptop.md"), "# Laptop\n\n- [ ] From the laptop\n");
  const m = new VaultMirror({ dir, primary: base.primary, fallbacks: [new FolderSource({ dir: share, label: "Vault share (SMB)", writable: true })], log: () => {} });
  const vault = new Vault(dir, { guard: m });

  // Laptop up: writes still go through the Obsidian API, not the share.
  assert.equal((await m.sync()).mode, "live");
  await vault.addTask("Via the API", { file: "Projects/Laptop.md" });
  assert.match(obs.files["Projects/Laptop.md"].content, /Via the API/);
  assert.doesNotMatch(await fs.readFile(path.join(share, "Projects", "Laptop.md"), "utf8"), /Via the API/);

  // Laptop away: the share is the vault, so writes land there.
  obs.state.up = false;
  const s = await m.sync();
  assert.equal(s.mode, "fallback");
  assert.equal(s.writable, true);
  await vault.addTask("While the laptop sleeps", { file: "Projects/Laptop.md" });
  assert.match(await fs.readFile(path.join(share, "Projects", "Laptop.md"), "utf8"), /- \[ \] While the laptop sleeps/);
  await vault.write("Inbox idea.md", "# Idea\n");
  assert.equal(await fs.readFile(path.join(share, "Inbox idea.md"), "utf8"), "# Idea\n");
  assert.deepEqual((await fs.readdir(share)).filter((n) => n.startsWith(".")), []); // no temp files left behind
  await vault.remove("Inbox idea.md");
  await assert.rejects(fs.access(path.join(share, "Inbox idea.md")));
  assert.equal(await vault.exists("Inbox idea.md"), false);
  await assert.rejects(vault.write("../escape.md", "x"));

  // Laptop back: deletes go through the API.
  obs.state.up = true;
  await m.sync();
  await vault.remove("Projects/Laptop.md");
  assert.deepEqual(obs.state.deletes, ["Projects/Laptop.md"]);
});

test("a read-only share stays read-only", async () => {
  const { dir, obs, mirror: base } = await mirrorSetup();
  const share = await fs.mkdtemp(path.join(os.tmpdir(), "hq-share-ro-"));
  await fs.writeFile(path.join(share, "Note.md"), "# Note\n");
  const m = new VaultMirror({ dir, primary: base.primary, fallbacks: [new FolderSource({ dir: share })], log: () => {} });
  obs.state.up = false;
  const s = await m.sync();
  assert.equal(s.writable, false);
  await assert.rejects(new Vault(dir, { guard: m }).write("Note.md", "x"), ReadOnlyError);
});
