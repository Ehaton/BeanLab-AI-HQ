// Workflows: each note in Workflows/ is an automation. Frontmatter sets the schedule,
// the body is the instruction the agent follows. Every run leaves a receipt in Runs/.
import { FOLDERS, isoDate, LAYOUT } from "./vault.js";

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function parseDays(days) {
  const v = String(days || "daily").toLowerCase().trim();
  if (v === "daily" || v === "every day" || v === "*") return [0, 1, 2, 3, 4, 5, 6];
  if (v === "weekdays") return [1, 2, 3, 4, 5];
  if (v === "weekends") return [0, 6];
  const list = Array.isArray(days) ? days : v.split(/[\s,]+/);
  return list.map((d) => DAY_NAMES.indexOf(String(d).toLowerCase().slice(0, 3))).filter((i) => i >= 0);
}

export function nextRun(wf, from = new Date()) {
  if (!wf.enabled || !/^\d{1,2}:\d{2}$/.test(String(wf.schedule || ""))) return null;
  const [h, m] = String(wf.schedule).split(":").map(Number);
  const days = parseDays(wf.days);
  for (let add = 0; add < 8; add++) {
    const d = new Date(from);
    d.setDate(d.getDate() + add);
    d.setHours(h, m, 0, 0);
    if (d > from && days.includes(d.getDay())) return d;
  }
  return null;
}

export class Scheduler {
  constructor(vault, agent, { log = console.log, layout = LAYOUT } = {}) {
    this.layout = layout;
    this.vault = vault;
    this.agent = agent;
    this.log = log;
    this.running = new Map(); // workflow path -> started ISO
    this.lastFired = new Map(); // workflow path -> "YYYY-MM-DD HH:MM"
    this.timer = null;
  }

  start() {
    this.timer = setInterval(() => this.tick().catch((e) => this.log("scheduler:", e.message)), 30_000);
    this.tick().catch(() => {});
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Frontmatter every HQ-owned note gets, following the vault's standard when the layout has one. */
  hqFields(extra = {}) {
    const L = this.layout;
    const fm = { ...extra };
    if (L.hub) fm.up = `[[${L.hub.path.split("/").pop().replace(/\.md$/, "")}]]`;
    if (L.standard.required.includes("tags")) fm.tags = fm.tags || ["homelab", "hermes"];
    if (L.standard.required.includes("updated")) fm.updated = isoDate(new Date());
    if (L.standard.source) fm.source = L.standard.source;
    return fm;
  }

  async ensureHub() {
    const hub = this.layout.hub;
    if (!hub || (await this.vault.exists(hub.path))) return;
    await this.vault.writeNote(hub.path, { type: "moc", status: "active", up: hub.up, tags: hub.tags || [], updated: isoDate(new Date()), source: this.layout.standard.source },
      `# BeanLab HQ\n\nNotes kept by BeanLab HQ: workflows, run receipts, the reading list and metrics.\n`);
  }

  async create(b) {
    const name = String(b.name || "").replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || `Automation ${Date.now()}`;
    await this.ensureHub();
    const fm = this.hqFields({ type: "workflow", status: "active", description: b.description || "", schedule: b.schedule || "", days: b.days || "weekdays", enabled: true, ...(b.provider ? { provider: b.provider } : {}), ...(b.model ? { model: b.model } : {}) });
    await this.vault.writeNote(`${FOLDERS.workflows}/${name}.md`, fm, `${b.instruction || b.description || ""}\n`);
  }

  async workflows() {
    const notes = await this.vault.listNotes(FOLDERS.workflows);
    return notes.map((n) => {
      const wf = {
        path: n.path,
        name: n.data.title || n.name,
        description: n.data.description || "",
        schedule: n.data.schedule || "",
        days: n.data.days || "daily",
        enabled: n.data.enabled !== false,
        provider: n.data.provider || "",
        model: n.data.model || "",
        instruction: n.body.trim(),
      };
      const next = nextRun(wf);
      return { ...wf, next: next ? next.toISOString() : null, running: this.running.has(n.path) };
    });
  }

  async runs(limit = 30) {
    const notes = await this.vault.listNotes(FOLDERS.runs);
    return notes
      .map((n) => ({ path: n.path, workflow: n.data.workflow, status: n.data.status, started: n.data.started, seconds: n.data.seconds, trigger: n.data.trigger, provider: n.data.provider || "" }))
      .sort((a, b) => String(b.started).localeCompare(String(a.started)))
      .slice(0, limit);
  }

  async tick() {
    if (!this.agent.enabled) return;
    // Workflows write to the vault; skip them while the mirror is read-only (laptop unreachable).
    if (this.vault.guard && !this.vault.guard.writable) return;
    const now = new Date();
    const stamp = `${isoDate(now)} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    for (const wf of await this.workflows()) {
      if (!wf.enabled || !wf.schedule || this.running.has(wf.path)) continue;
      const [h, m] = String(wf.schedule).split(":").map(Number);
      if (now.getHours() !== h || now.getMinutes() !== m) continue;
      if (!parseDays(wf.days).includes(now.getDay())) continue;
      if (this.lastFired.get(wf.path) === stamp) continue;
      this.lastFired.set(wf.path, stamp);
      this.run(wf.path, "schedule").catch((e) => this.log(`workflow ${wf.name} failed:`, e.message));
    }
  }

  async run(path, trigger = "manual") {
    const wf = (await this.workflows()).find((w) => w.path === path);
    if (!wf) throw new Error(`no workflow at ${path}`);
    if (this.running.has(path)) throw new Error(`${wf.name} is already running`);
    const provider = this.agent.provider(wf.provider || undefined);
    const started = new Date();
    this.running.set(path, started.toISOString());
    const steps = [];
    let status = "done";
    let output = "";
    try {
      const res = await this.agent.run({
        conversationId: `workflow:${path}:${started.getTime()}`,
        mode: "workflow",
        providerId: wf.provider || undefined,
        model: wf.model || undefined,
        message: `Run the workflow "${wf.name}".\n\n${wf.instruction}`,
        context: `automation run, trigger ${trigger}; nobody is watching live, so finish the job and report what you did`,
        emit: (ev) => {
          if (ev.type === "tool") steps.push(`- ${ev.name} ${JSON.stringify(ev.input).slice(0, 160)}`);
          if (ev.type === "tool_result" && !ev.ok) steps.push(`  - ⚠ ${ev.summary}`);
          if (ev.type === "error") status = "failed";
        },
      });
      output = res.text;
    } catch (err) {
      status = "failed";
      output = `Error: ${err.message}`;
    } finally {
      this.running.delete(path);
      this.agent.reset(`workflow:${path}:${started.getTime()}`);
    }
    const seconds = Math.round((Date.now() - started.getTime()) / 1000);
    const slug = wf.name.replace(/[^\w -]/g, "").replace(/\s+/g, "-").toLowerCase();
    const hhmm = `${String(started.getHours()).padStart(2, "0")}${String(started.getMinutes()).padStart(2, "0")}`;
    const receipt = `${FOLDERS.runs}/${isoDate(started)}-${hhmm}-${slug}.md`;
    await this.ensureHub().catch(() => {});
    await this.vault.writeNote(
      receipt,
      this.hqFields({ type: "run", workflow: wf.name, status, trigger, provider: provider?.id || "none", model: wf.model || provider?.model || "", started: started.toISOString(), seconds }),
      `# ${wf.name} · ${isoDate(started)}\n\nWorkflow: [[${wf.path.split("/").pop().replace(/\.md$/, "")}]]\n\n## Output\n\n${output || "_(no output)_"}\n\n## Steps\n\n${steps.join("\n") || "_(no tool calls)_"}\n`,
    );
    this.log(`workflow ${wf.name}: ${status} in ${seconds}s -> ${receipt}`);
    return { receipt, status, seconds };
  }
}
