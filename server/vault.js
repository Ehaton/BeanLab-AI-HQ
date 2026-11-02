// Vault access: everything HQ knows lives in plain Markdown files that Obsidian can open.
// Frontmatter is a small YAML subset (scalars, inline [lists], quoted strings).
import fs from "node:fs/promises";
import path from "node:path";
import { loadLayout, under, dailyPath, renderTemplate } from "./layout.js";

// How this vault is organised (see layout.js). HQ's own notes live under LAYOUT.home ("BeanLab HQ");
// everything else in the vault is still read, searched, linked and available to the agent.
export const LAYOUT = loadLayout();
export const HQ_HOME = LAYOUT.home;
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const FOLDERS = {
  projects: dirOf(LAYOUT.projects.create.replace("{name}/{name}", "{name}")),
  people: dirOf(LAYOUT.people.create),
  decisions: dirOf(LAYOUT.decisions.create),
  signals: LAYOUT.clippings.folder,
  workflows: LAYOUT.workflows,
  runs: LAYOUT.runs,
  daily: LAYOUT.daily.folder,
  metrics: dirOf(LAYOUT.metricsCsv),
};

export class Vault {
  /**
   * @param {string} root
   * @param {{ guard?: { prepare(rel: string): Promise<void>, commit(rel: string, content: string, writeLocal: () => Promise<void>): Promise<void> } }} [opts]
   *   `guard` (a VaultMirror) sends writes to the real vault first and blocks them while it is read-only.
   */
  constructor(root, { guard = null } = {}) {
    this.root = path.resolve(root);
    this.guard = guard;
  }

  // Every write goes through here so the guard sees it.
  async commit(abs, content) {
    const writeLocal = async () => {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
    };
    if (this.guard) await this.guard.commit(this.rel(abs), content, writeLocal);
    else await writeLocal();
  }

  // Confine any caller-supplied (including model-supplied) path to the vault root.
  resolve(rel) {
    if (typeof rel !== "string" || rel.trim() === "") throw new Error("path is required");
    let clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean.toLowerCase().endsWith(".md") && !clean.toLowerCase().endsWith(".csv")) clean += ".md";
    const abs = path.resolve(this.root, clean);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) throw new Error("path escapes the vault");
    if (abs.split(path.sep).some((seg) => seg.startsWith(".") && seg.length > 1)) throw new Error("hidden paths are off limits");
    return abs;
  }

  rel(abs) {
    return path.relative(this.root, abs).split(path.sep).join("/");
  }

  async exists(rel) {
    try { await fs.access(this.resolve(rel)); return true; } catch { return false; }
  }

  /** Delete a note (through the guard, so the real vault changes first). */
  async remove(rel) {
    const abs = this.resolve(rel);
    const removeLocal = () => fs.unlink(abs).catch((e) => { if (e.code !== "ENOENT") throw e; });
    if (this.guard) await this.guard.removeNote(this.rel(abs), removeLocal);
    else await removeLocal();
  }

  async read(rel) {
    const abs = this.resolve(rel);
    const raw = await fs.readFile(abs, "utf8");
    const { data, body } = parseFrontmatter(raw);
    const stat = await fs.stat(abs);
    return { path: this.rel(abs), name: path.basename(abs, ".md"), data, body, raw, mtime: stat.mtime.toISOString() };
  }

  async write(rel, content) {
    const abs = this.resolve(rel);
    await this.commit(abs, content);
    return this.rel(abs);
  }

  async writeNote(rel, data, body) {
    return this.write(rel, stringifyFrontmatter(data, body));
  }

  async append(rel, text) {
    const abs = this.resolve(rel);
    await this.guard?.prepare(this.rel(abs));
    let cur = "";
    try { cur = await fs.readFile(abs, "utf8"); } catch { /* new file */ }
    const prefix = cur.length && !cur.endsWith("\n") ? "\n" : "";
    await this.commit(abs, cur + prefix + text + (text.endsWith("\n") ? "" : "\n"));
    return this.rel(abs);
  }

  /** Change only the given frontmatter keys, leaving every other line (formatting, lists, comments) untouched. */
  async updateData(rel, patch) {
    await this.guard?.prepare(this.rel(this.resolve(rel)));
    const note = await this.read(rel);
    await this.write(rel, patchFrontmatter(note.raw, patch));
    const data = { ...note.data, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === null) delete data[k];
    return { ...note, data };
  }

  /** Insert a line at the end of the section under a heading containing `heading` (created if missing). */
  async insertUnderHeading(rel, heading, line) {
    const abs = this.resolve(rel);
    await this.guard?.prepare(this.rel(abs));
    const lines = (await fs.readFile(abs, "utf8")).split("\n");
    const want = String(heading).toLowerCase();
    let start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.toLowerCase().includes(want));
    if (start < 0) { lines.push("", `## ${heading}`); start = lines.length - 1; }
    const level = (/^(#+)/.exec(lines[start]) || ["", "##"])[1].length;
    let end = start + 1;
    while (end < lines.length && !(new RegExp(`^#{1,${level}}\\s`).test(lines[end]))) end++;
    // Drop empty "- [ ]" placeholder lines left by templates, then insert after the last non-blank line.
    for (let i = end - 1; i > start; i--) if (/^\s*[-*] \[ \]\s*$/.test(lines[i])) { lines.splice(i, 1); end--; }
    let at = end;
    while (at > start + 1 && lines[at - 1].trim() === "") at--;
    lines.splice(at, 0, line);
    await this.commit(abs, lines.join("\n"));
  }

  /** Path of the daily note for an ISO date, creating it from the vault's template when missing. */
  async ensureDaily(isoDay) {
    const rel = dailyPath(LAYOUT, isoDay);
    if (await this.exists(rel)) return rel;
    const [y, m, d] = isoDay.split("-").map(Number);
    const date = new Date(y, m - 1, d, 9, 0);
    let text = null;
    if (LAYOUT.daily.template) {
      try { text = renderTemplate(await fs.readFile(this.resolve(LAYOUT.daily.template), "utf8"), { date, title: path.basename(rel, ".md") }); } catch { /* no template */ }
    }
    await this.write(rel, text ?? dailyTemplate(isoDay, LAYOUT.daily));
    return rel;
  }

  async listFiles(dir = "") {
    const out = [];
    const start = dir ? path.resolve(this.root, dir) : this.root;
    if (!start.startsWith(this.root)) return out;
    const walk = async (d) => {
      let entries;
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue; // .obsidian, .trash, .git
        const abs = path.join(d, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (e.name.endsWith(".md")) out.push(this.rel(abs));
      }
    };
    await walk(start);
    return out.sort();
  }

  async listNotes(dir) {
    const files = await this.listFiles(dir);
    const notes = await Promise.all(files.map((f) => this.read(f).catch(() => null)));
    return notes.filter(Boolean);
  }

  async search(query, limit = 20) {
    const q = String(query || "").toLowerCase().trim();
    if (!q) return [];
    const notes = await this.listNotes("");
    const hits = [];
    for (const n of notes) {
      const hay = n.raw.toLowerCase();
      const nameHit = n.name.toLowerCase().includes(q);
      const idx = hay.indexOf(q);
      if (!nameHit && idx < 0) continue;
      const at = Math.max(0, idx);
      hits.push({
        path: n.path,
        name: n.name,
        score: (nameHit ? 10 : 0) + hay.split(q).length - 1,
        excerpt: idx >= 0 ? n.raw.slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, " ").trim() : n.body.slice(0, 200).replace(/\s+/g, " "),
      });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  // ---- Tasks: Obsidian Tasks plugin syntax: "- [ ] text 📅 2026-11-02 ⏫" ----
  async listTasks({ includeDone = false } = {}) {
    const notes = await this.listNotes("");
    const tasks = [];
    for (const n of notes) {
      if (under(n.path, LAYOUT.tasks.exclude)) continue; // archive, templates, clipped pages, run receipts
      n.raw.split("\n").forEach((line, i) => {
        const t = parseTaskLine(line);
        if (!t) return;
        if (t.done && !includeDone) return;
        tasks.push({ ...t, id: `${n.path}#${i + 1}`, file: n.path, note: n.name, line: i + 1 });
      });
    }
    return tasks;
  }

  async setTaskDone(id, done = true) {
    const [file, lineStr] = String(id).split("#");
    const lineNo = Number(lineStr);
    const abs = this.resolve(file);
    await this.guard?.prepare(this.rel(abs));
    const lines = (await fs.readFile(abs, "utf8")).split("\n");
    const line = lines[lineNo - 1];
    if (!line || !parseTaskLine(line)) throw new Error(`no task at ${id}`);
    const today = isoDate(new Date());
    lines[lineNo - 1] = done
      ? line.replace(/- \[ \]/, "- [x]").replace(/\s*✅ \d{4}-\d{2}-\d{2}/, "") + ` ✅ ${today}`
      : line.replace(/- \[[xX]\]/, "- [ ]").replace(/\s*✅ \d{4}-\d{2}-\d{2}/, "");
    await this.commit(abs, lines.join("\n"));
    return parseTaskLine(lines[lineNo - 1]);
  }

  async addTask(text, { file, due, priority, heading } = {}) {
    if (!file) {
      // Default: today's daily note, under its tasks heading.
      const daily = await this.ensureDaily(isoDate(new Date()));
      let line = `- [ ] ${text.trim()}`;
      if (priority === "high") line += " ⏫";
      if (due) line += ` 📅 ${due}`;
      await this.insertUnderHeading(daily, heading || LAYOUT.daily.tasksHeading, line);
      return { file: daily, line };
    }
    if (heading) {
      let line = `- [ ] ${text.trim()}`;
      if (priority === "high") line += " ⏫";
      if (due) line += ` 📅 ${due}`;
      await this.insertUnderHeading(file, heading, line);
      return { file: this.rel(this.resolve(file)), line };
    }
    const target = file;
    let line = `- [ ] ${text.trim()}`;
    if (priority === "high") line += " ⏫";
    if (due) line += ` 📅 ${due}`;
    if (!(await this.exists(target)) && target.startsWith(FOLDERS.daily + "/")) {
      await this.write(target, dailyTemplate(path.basename(target, ".md")));
    }
    await this.append(target, line);
    return { file: this.rel(this.resolve(target)), line };
  }

  // ---- Links for the graph view ----
  async graph() {
    const notes = await this.listNotes("");
    const byName = new Map(notes.map((n) => [n.name.toLowerCase(), n]));
    // Colour groups follow the layout (for numbered PARA: the vault's own graph legend).
    const groupOf = (p) => LAYOUT.graph.find((g) => under(p, [g.prefix]))?.label || "Notes";
    const nodes = notes.map((n) => ({ id: n.path, name: n.name, group: groupOf(n.path) }));
    const links = [];
    for (const n of notes) {
      for (const m of n.raw.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) {
        const target = byName.get(m[1].trim().toLowerCase()) || byName.get(path.basename(m[1].trim()).toLowerCase());
        if (target && target.path !== n.path) links.push({ source: n.path, target: target.path });
      }
    }
    const MAX = Number(process.env.HQ_GRAPH_MAX_NODES || 500);
    if (nodes.length <= MAX) return { nodes, links, total: nodes.length };
    const deg = new Map();
    for (const l of links) { deg.set(l.source, (deg.get(l.source) || 0) + 1); deg.set(l.target, (deg.get(l.target) || 0) + 1); }
    const keep = new Set([...nodes].sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0)).slice(0, MAX).map((n) => n.id));
    return { nodes: nodes.filter((n) => keep.has(n.id)), links: links.filter((l) => keep.has(l.source) && keep.has(l.target)), total: nodes.length, groups: graphGroups() };
  }

  // ---- Metrics: Metrics/metrics.csv with date,metric,value ----
  async metrics() {
    let raw = "";
    try { raw = await fs.readFile(this.resolve(LAYOUT.metricsCsv), "utf8"); } catch { return {}; }
    const series = {};
    for (const line of raw.split("\n").slice(1)) {
      const [date, metric, value] = line.split(",").map((s) => s && s.trim());
      if (!date || !metric || value === undefined || value === "") continue;
      (series[metric] ||= []).push({ date, value: Number(value) });
    }
    for (const s of Object.values(series)) s.sort((a, b) => a.date.localeCompare(b.date));
    return series;
  }

  async recordMetric(metric, value, date = isoDate(new Date())) {
    if (!/^[\w .-]+$/.test(metric)) throw new Error("metric names may only use letters, numbers, space, dot, dash, underscore");
    const rel = LAYOUT.metricsCsv;
    if (!(await this.exists(rel))) await this.write(rel, "date,metric,value\n");
    await this.append(rel, `${date},${metric},${Number(value)}`);
  }
}

// ---------- helpers ----------

export function isoDate(d) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

function graphGroups() {
  const seen = new Map();
  for (const g of LAYOUT.graph) if (!seen.has(g.label)) seen.set(g.label, g.color);
  return Object.fromEntries([...seen, ["Notes", "#c9a5f7"]]);
}

/** Replace, add or (with null) remove frontmatter keys without reformatting the rest of the block. */
export function patchFrontmatter(raw, patch) {
  const fmt = (v) => {
    if (Array.isArray(v)) return `[${v.join(", ")}]`;
    if (typeof v === "string" && (/^[\s]|[\s]$|[:#\[\]{},"']/.test(v) || v === "" || /^(true|false|null|-?\d+(\.\d+)?)$/.test(v))) return JSON.stringify(v);
    return String(v);
  };
  let fm = [], body = raw, hasFm = raw.startsWith("---");
  if (hasFm) {
    const end = raw.indexOf("\n---", 3);
    fm = raw.slice(raw.indexOf("\n") + 1, end).split("\n");
    body = raw.slice(end + 4).replace(/^\r?\n/, "");
  }
  for (const [key, value] of Object.entries(patch)) {
    const i = fm.findIndex((l) => new RegExp(`^${key}:`).test(l));
    let j = i + 1;
    if (i >= 0) while (j < fm.length && /^\s+(-|\S)/.test(fm[j]) && !/^[\w-]+:/.test(fm[j])) j++; // its block-list lines
    if (value === null || value === undefined) { if (i >= 0) fm.splice(i, j - i); continue; }
    const line = `${key}: ${fmt(value)}`;
    if (i >= 0) fm.splice(i, j - i, line);
    else fm.push(line);
  }
  return `---\n${fm.join("\n")}\n---\n${body}`;
}

export function dailyTemplate(date, daily = { planHeading: "Plan", tasksHeading: "Tasks" }) {
  return `---\ntype: daily\ndate: ${date}\n---\n# ${date}\n\n## ${daily.planHeading}\n\n## Log\n\n## ${daily.tasksHeading}\n`;
}

export function parseTaskLine(line) {
  const m = /^\s*[-*] \[( |x|X)\] (.+)$/.exec(line);
  if (!m) return null;
  let text = m[2];
  const due = /📅 (\d{4}-\d{2}-\d{2})/.exec(text)?.[1] || null;
  const doneOn = /✅ (\d{4}-\d{2}-\d{2})/.exec(text)?.[1] || null;
  const priority = text.includes("⏫") || text.includes("🔺") ? "high" : text.includes("🔽") ? "low" : "normal";
  text = text.replace(/[📅✅⏳🛫] \d{4}-\d{2}-\d{2}/gu, "").replace(/[⏫🔺🔼🔽]/gu, "").trim();
  return { text, done: m[1] !== " ", due, doneOn, priority };
}

export function parseFrontmatter(raw) {
  if (!raw.startsWith("---")) return { data: {}, body: raw };
  const end = raw.indexOf("\n---", 3);
  if (end < 0) return { data: {}, body: raw };
  const block = raw.slice(raw.indexOf("\n") + 1, end);
  const body = raw.slice(end + 4).replace(/^\r?\n/, "");
  const data = {};
  let listKey = null;
  for (const line of block.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) { data[listKey].push(parseScalar(item[1])); continue; }
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, val] = kv;
    if (val === "") { data[key] = []; listKey = key; continue; }
    listKey = null;
    data[key] = parseScalar(val);
  }
  for (const [k, v] of Object.entries(data)) if (Array.isArray(v) && v.length === 0) data[k] = "";
  return { data, body };
}

function parseScalar(v) {
  v = v.trim();
  if (v.startsWith("[") && v.endsWith("]")) return v.slice(1, -1).split(",").map((s) => parseScalar(s)).filter((s) => s !== "");
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v === "true") return true;
  if (v === "false") return false;
  if (v === "null" || v === "~") return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

function fmtScalar(v) {
  if (Array.isArray(v)) return `[${v.map(fmtScalar).join(", ")}]`;
  if (typeof v === "string" && (/^[\s]|[\s]$|[:#\[\]{},"']/.test(v) || v === "" || /^(true|false|null|-?\d+(\.\d+)?)$/.test(v))) return JSON.stringify(v);
  return String(v);
}

export function stringifyFrontmatter(data, body = "") {
  const keys = Object.keys(data || {});
  if (!keys.length) return body;
  const lines = keys.map((k) => `${k}: ${fmtScalar(data[k])}`);
  return `---\n${lines.join("\n")}\n---\n${body.startsWith("\n") ? body.slice(1) : body}`;
}
