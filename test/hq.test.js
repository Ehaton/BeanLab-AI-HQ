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
