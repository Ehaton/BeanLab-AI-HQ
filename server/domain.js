// What the dashboard shows, computed from the vault through the layout profile (layout.js).
// Notes are found by frontmatter `type` wherever they live, so filing or moving them in Obsidian
// (or by Hermes) never breaks HQ. Folders only decide where HQ creates new notes.
import fs from "node:fs/promises";
import path from "node:path";
import { isoDate, parseTaskLine, patchFrontmatter } from "./vault.js";
import { under, renderTemplate, dailyPath, parseDateName } from "./layout.js";

const todayStr = () => isoDate(new Date());
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);
const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 90);
const lower = (v) => String(v ?? "").toLowerCase();

export function firstPara(body) {
  return (body || "").split("\n")
    .filter((l) => l.trim() && !l.startsWith("#") && !l.startsWith(">") && !/^\s*[-*] \[/.test(l) && !/^\s*\|/.test(l) && !/^\[!/.test(l))
    .slice(0, 2).join(" ").replace(/\s+/g, " ").slice(0, 240);
}

export class Domain {
  constructor(vault, layout, { owner = "owner" } = {}) {
    this.vault = vault;
    this.L = layout;
    this.owner = owner;
    this.cache = null;
  }

  // ---------- note index ----------

  /** All notes outside the archive and templates, memoised briefly so one page load scans once. */
  async notes() {
    if (this.cache && Date.now() - this.cache.at < 3000) return this.cache.notes;
    const skip = [...(this.L.agent.deny || []), "Templates", "04-Resources/Templates", "TaskNotes"].filter((p) => !under(p, [this.L.clippings.folder]));
    const notes = (await this.vault.listNotes("")).filter((n) => !under(n.path, skip));
    this.cache = { at: Date.now(), notes };
    return notes;
  }

  invalidate() {
    this.cache = null;
  }

  byType(notes, types) {
    const want = types.map(lower);
    return notes.filter((n) => want.includes(lower(n.data.type)));
  }

  // ---------- creating notes the vault's way ----------

  async ensureHub() {
    const hub = this.L.hub;
    if (!hub || (await this.vault.exists(hub.path))) return;
    await this.vault.writeNote(hub.path, { type: "moc", status: "active", up: hub.up, tags: hub.tags || [], updated: todayStr(), source: this.L.standard.source },
      `# BeanLab HQ\n\nNotes kept by [[BeanLab HQ]]: workflows, run receipts, the reading list and metrics. Everything else HQ shows comes from the rest of the vault.\n`);
  }

  /** New note at a layout path, from the vault's template when there is one. */
  async createFromTemplate(pattern, template, name, fields = {}, fallbackBody = "") {
    const rel = pattern.replaceAll("{name}", safeName(name));
    if (await this.vault.exists(rel)) throw Object.assign(new Error(`${rel} already exists`), { status: 409 });
    let text = null;
    if (template) {
      try { text = renderTemplate((await this.vault.read(template)).raw, { date: new Date(), title: safeName(name) }); } catch { /* template missing */ }
    }
    if (!text) text = `---\ntype: note\n---\n# ${safeName(name)}\n\n${fallbackBody}`;
    const patch = { ...fields };
    if (this.L.standard.source) patch.source = this.L.standard.source;
    if (this.L.standard.required.includes("updated")) patch.updated = todayStr();
    await this.vault.write(rel, patchFrontmatter(text, patch));
    this.invalidate();
    return rel;
  }

  // ---------- projects, people, decisions ----------

  async projects() {
    return this.byType(await this.notes(), this.L.projects.types).map((n) => {
      const tasks = n.raw.split("\n").map(parseTaskLine).filter(Boolean);
      const done = tasks.filter((t) => t.done).length;
      const declared = Number(n.data.progress);
      const progress = declared > 0 ? declared : tasks.length ? Math.round((done / tasks.length) * 100) : 0;
      const next = tasks.find((t) => !t.done);
      return {
        path: n.path, name: n.data.title || n.name, status: lower(n.data.status || "active"), kind: lower(n.data.type),
        area: n.data.area || n.data.section || n.path.split("/").slice(0, -1).join("/"), due: n.data.due || null, priority: n.data.priority || null,
        progress, open: tasks.length - done, total: tasks.length, next: next ? next.text : null, summary: firstPara(n.body),
      };
    });
  }

  async createProject({ name, summary = "", due = "", status = "active" }) {
    if (!safeName(name)) throw Object.assign(new Error("name is required"), { status: 400 });
    const fields = { status, ...(due ? { due } : {}), ...(this.L.projects.up ? { up: this.L.projects.up } : {}) };
    if (!this.L.projects.template) Object.assign(fields, { type: "project", created: todayStr() });
    const rel = await this.createFromTemplate(this.L.projects.create, this.L.projects.template, name, fields, `${summary}\n\n## ${this.L.projects.taskHeading}\n\n`);
    if (summary && this.L.projects.template) await this.vault.insertUnderHeading(rel, "Summary", summary);
    return rel;
  }

  async people() {
    const today = todayStr();
    return this.byType(await this.notes(), this.L.people.types).map((n) => {
      const fu = n.data.follow_up || null;
      const bucket = !n.data.next_action ? "no-next-step" : !fu ? "needs-date" : fu <= today ? "due" : lower(n.data.state) === "waiting" ? "waiting" : "upcoming";
      return {
        path: n.path, name: n.name, org: n.data.org || "", role: n.data.role || "", next_action: n.data.next_action || "", follow_up: fu,
        state: lower(n.data.state || n.data.status || "active"), email: n.data.email || "", last_contact: n.data.last_contact || null, bucket, summary: firstPara(n.body),
      };
    }).sort((a, b) => String(a.follow_up || "9999").localeCompare(String(b.follow_up || "9999")));
  }

  async decisions() {
    const today = todayStr();
    const open = (this.L.decisions.open || ["open"]).map(lower);
    return this.byType(await this.notes(), this.L.decisions.types)
      .map((n) => ({ path: n.path, title: n.data.title || n.name, kind: n.data.kind || "decision", status: lower(n.data.status || "open"), due: n.data.due || null, snoozed_until: n.data.snoozed_until || null, summary: firstPara(n.body), project: n.data.project || null }))
      .filter((d) => (open.includes(d.status) && !(d.snoozed_until && d.snoozed_until > today)) || (d.status === "snoozed" && d.snoozed_until && d.snoozed_until <= today))
      .sort((a, b) => String(a.due || "9999").localeCompare(String(b.due || "9999")));
  }

  async actOnDecision({ path: p, action, note, until }) {
    const today = todayStr();
    const resolved = this.L.decisions.resolvedStatus || "resolved";
    const patch = action === "resolve" ? { status: resolved, decided_by: this.owner, date: today, snoozed_until: null }
      : action === "snooze" ? { snoozed_until: until || isoDate(new Date(Date.now() + 2 * 86400000)) }
      : action === "reopen" ? { status: (this.L.decisions.open || ["open"])[0], snoozed_until: null } : null;
    if (!patch) throw Object.assign(new Error("action must be resolve, snooze or reopen"), { status: 400 });
    if (this.L.standard.required.includes("updated")) patch.updated = today;
    await this.vault.updateData(p, patch);
    if (note) await this.vault.append(p, `\n> ${today} · ${action}: ${note}`);
    this.invalidate();
  }

  // ---------- Open Issues checklist ----------

  async issues() {
    const file = this.L.issues?.file;
    if (!file || !(await this.vault.exists(file))) return [];
    const note = await this.vault.read(file);
    const out = [];
    let section = "";
    note.raw.split("\n").forEach((line, i) => {
      const h = /^#{2,4}\s+(.*)$/.exec(line);
      if (h) { section = h[1].trim(); return; }
      const t = parseTaskLine(line);
      if (t && !t.done) out.push({ id: `${note.path}#${i + 1}`, path: note.path, text: t.text, severity: section || "Open", due: t.due });
    });
    const rank = (s) => ({ high: 0, critical: 0, medium: 1, low: 2 }[lower(s)] ?? 3);
    return out.sort((a, b) => rank(a.severity) - rank(b.severity));
  }

  // ---------- inbox notes ----------

  async inboxNotes() {
    const ib = this.L.inbox;
    if (!ib) return [];
    const today = todayStr();
    return (await this.notes())
      .filter((n) => under(n.path, [ib.folder]) && !(ib.ignore || []).includes(n.path.split("/").pop()))
      .map((n) => {
        const since = String(n.data.created || n.data.updated || n.mtime).slice(0, 10);
        return { path: n.path, title: n.data.title || n.name, from: n.data.source || "", type: n.data.type || "", age: Math.max(0, daysBetween(since, today)), summary: firstPara(n.body) };
      })
      .sort((a, b) => b.age - a.age);
  }

  // ---------- clippings & reading list ----------

  async readingList() {
    const rel = this.L.clippings.readingList;
    const state = new Map();
    if (!rel || !(await this.vault.exists(rel))) return { path: rel, state };
    let section = "";
    for (const line of (await this.vault.read(rel)).raw.split("\n")) {
      const h = /^##\s+(.*)$/.exec(line);
      if (h) { section = /archiv/i.test(h[1]) ? "archived" : /later/i.test(h[1]) ? "later" : ""; continue; }
      const m = /\[\[([^\]|#]+)/.exec(line);
      if (m && section) state.set(m[1].trim().replace(/\.md$/, ""), section);
    }
    return { path: rel, state };
  }

  async setClipState(clipPath, state) {
    const { path: rel, state: map } = await this.readingList();
    const key = clipPath.replace(/\.md$/, "");
    if (state === "new") map.delete(key); else map.set(key, state);
    const titleOf = (p) => p.split("/").pop();
    const list = (s) => [...map].filter(([, v]) => v === s).map(([p]) => `- [[${p}|${titleOf(p)}]]`).join("\n") || "_Nothing yet._";
    await this.ensureHub();
    const fm = this.L.hub
      ? { type: "resource", status: "active", up: `[[${this.L.hub.path.split("/").pop().replace(/\.md$/, "")}]]`, tags: ["learning"], updated: todayStr(), source: this.L.standard.source }
      : { type: "resource", updated: todayStr() };
    await this.vault.writeNote(rel, fm, `# Reading list\n\nKept by BeanLab HQ's Content view. Links point at [[${this.L.clippings.index?.replace(/\.md$/, "") || "Signals"}]] entries; the clipped notes themselves are never edited.\n\n## For later\n\n${list("later")}\n\n## Archived\n\n${list("archived")}\n`);
    this.invalidate();
  }

  async clips() {
    const C = this.L.clippings;
    const { state } = await this.readingList();
    const today = todayStr();
    return this.byType(await this.notes(), C.types)
      .filter((n) => !C.index || n.path.split("/").pop() !== C.index)
      .map((n) => {
        const inner = under(n.path, [C.folder]) ? n.path.slice(C.folder.length + 1) : n.path;
        const topic = inner.includes("/") ? inner.split("/")[0] : C.raw ? "Unfiled" : "";
        const srcUrl = /^https?:\/\//.test(String(n.data.source)) ? n.data.source : "";
        const url = n.data.url || srcUrl;
        let site = n.data.site || (srcUrl ? "" : n.data.source) || "";
        if (!site && url) { try { site = new URL(url).hostname; } catch { /* bad url */ } }
        const saved = String(n.data.clipped || n.data.saved || n.data.created || n.mtime).slice(0, 10);
        return {
          path: n.path, title: n.data.title || n.name, url, site, topic, saved, age: Math.max(0, daysBetween(saved, today)),
          score: Number(n.data.score || 0), summary: n.data.summary || firstPara(n.body), state: state.get(n.path.replace(/\.md$/, "")) || "new",
          tags: Array.isArray(n.data.tags) ? n.data.tags.filter((t) => t !== "clippings") : [],
        };
      })
      .sort((a, b) => b.saved.localeCompare(a.saved) || b.score - a.score);
  }

  /** Capture a link as a raw clip (filed later like Web Clipper clips) or an idea as an inbox note. */
  async capture({ url = "", title = "", note = "" }) {
    const C = this.L.clippings;
    const today = todayStr();
    if (url) {
      let u;
      try { u = new URL(url); } catch { throw Object.assign(new Error("not a valid URL"), { status: 400 }); }
      if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error("only http(s) links"), { status: 400 });
      const name = safeName(title || `${u.hostname}${u.pathname.replace(/\/$/, "")}`) || u.hostname;
      const rel = C.capture.replaceAll("{name}", name);
      const fm = C.raw
        ? { type: "clipping", status: "active", title: name, source: u.href, site: u.hostname, clipped: today, updated: today, tags: ["clippings"], up: C.index ? `[[${C.index.replace(/\.md$/, "")}]]` : null }
        : { type: C.types[0], source: u.hostname, url: u.href, score: 0, saved: today };
      for (const k of Object.keys(fm)) if (fm[k] === null) delete fm[k];
      await this.vault.writeNote(rel, fm, `${note ? `${note}\n\n` : ""}> Captured from BeanLab HQ on ${today}. Only the link was saved; open the source for the full page, or clip it with Web Clipper to keep the text.\n`);
      this.invalidate();
      return rel;
    }
    const name = safeName(title || note.split("\n")[0]) || `Idea ${today}`;
    const rel = C.captureIdeas.replaceAll("{name}", name);
    const inInbox = this.L.inbox && under(rel, [this.L.inbox.folder]);
    const fm = inInbox
      ? { type: "resource", status: "active", tags: ["inbox"], updated: today, source: this.L.standard.source }
      : { type: C.types[0], source: "idea", score: 0, saved: today };
    await this.vault.writeNote(rel, fm, `# ${name}\n\n${note && note !== name ? note : ""}\n`);
    this.invalidate();
    return rel;
  }

  // ---------- dropped files (outside the vault) ----------

  async drops() {
    const dir = this.L.dropDir;
    const D = this.L.drops;
    if (!dir || !D) return { enabled: false, files: [] };
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { return { enabled: true, error: e.code || e.message, files: [] }; }
    const files = [];
    for (const e of entries) {
      if (!e.isFile() || e.name.startsWith(".")) continue;
      const st = await fs.stat(path.join(dir, e.name));
      const ext = path.extname(e.name).toLowerCase();
      const route = D.paperless.includes(ext) ? "Paperless (OCR)" : D.indexed.includes(ext) ? "Search index" : "Not handled";
      const minutes = Math.round((Date.now() - st.mtimeMs) / 60000);
      files.push({ name: e.name, size: st.size, modified: st.mtime.toISOString(), minutes, route, stuck: route === "Paperless (OCR)" && minutes > D.stuckAfterMinutes });
    }
    return { enabled: true, files: files.sort((a, b) => a.minutes - b.minutes) };
  }

  // ---------- daily plan ----------

  async planFor(date = todayStr()) {
    const rel = dailyPath(this.L, date);
    const note = await this.vault.read(rel).catch(() => null);
    const heading = this.L.daily.planHeading;
    if (!note) return { file: rel, heading, exists: false, items: [] };
    const lines = note.raw.split("\n");
    const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && lower(l).includes(lower(heading)));
    if (start < 0) return { file: rel, heading, exists: true, items: [] };
    const level = /^(#+)/.exec(lines[start])[1].length;
    const items = [];
    for (let i = start + 1; i < lines.length && !new RegExp(`^#{1,${level}}\\s`).test(lines[i]); i++) {
      const t = parseTaskLine(lines[i]);
      if (t) items.push({ ...t, id: `${rel}#${i + 1}`, origin: /\[\[([^\]|]+)/.exec(lines[i])?.[1] || null });
    }
    return { file: rel, heading, exists: true, items };
  }

  async addToPlan(text, origin) {
    const rel = await this.vault.ensureDaily(todayStr());
    const clean = String(text).replace(/\s*\[\[[^\]]+\]\]\s*$/, "").trim();
    await this.vault.insertUnderHeading(rel, this.L.daily.planHeading, `- [ ] ${clean}${origin ? ` [[${origin}]]` : ""}`);
    this.invalidate();
    return this.planFor();
  }

  async reorderPlan(ids) {
    const rel = await this.vault.ensureDaily(todayStr());
    const lines = (await this.vault.read(rel)).raw.split("\n");
    const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && lower(l).includes(lower(this.L.daily.planHeading)));
    if (start < 0) return this.planFor();
    const level = /^(#+)/.exec(lines[start])[1].length;
    let end = start + 1;
    while (end < lines.length && !new RegExp(`^#{1,${level}}\\s`).test(lines[end])) end++;
    const block = lines.slice(start + 1, end);
    const taskIdx = block.map((l, i) => (parseTaskLine(l) ? i : -1)).filter((i) => i >= 0);
    const byId = new Map(taskIdx.map((i) => [`${rel}#${start + 2 + i}`, block[i]]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    for (const [id, line] of byId) if (!ids.includes(id)) ordered.push(line);
    const rest = block.filter((_, i) => !taskIdx.includes(i) && block[i].trim() !== "");
    lines.splice(start + 1, end - start - 1, ...rest, ...ordered, "");
    await this.vault.write(rel, lines.join("\n"));
    return this.planFor();
  }

  async suggestions() {
    const [tasks, plan] = await Promise.all([this.vault.listTasks(), this.planFor()]);
    const planned = new Set(plan.items.map((i) => i.text));
    const today = todayStr();
    const issueFile = this.L.issues?.file;
    return tasks
      .filter((t) => !under(t.file, [this.L.daily.folder]) && t.file !== issueFile && !planned.has(t.text))
      .filter((t) => !/^_.*_$/.test(t.text.trim()) && !/^(e\.g\.|example:|todo:?$)/i.test(t.text.trim())) // template placeholders
      .map((t) => ({ ...t, weight: (t.priority === "high" ? 3 : 0) + (t.due ? (t.due <= today ? 4 : daysBetween(today, t.due) <= 3 ? 2 : 0) : 0) }))
      .sort((a, b) => b.weight - a.weight || String(a.due || "9999").localeCompare(String(b.due || "9999")))
      .slice(0, 8);
  }

  // ---------- metrics ----------

  async metrics() {
    const series = await this.vault.metrics();
    const fields = this.L.daily.fields || [];
    const notes = await this.notes();
    if (fields.length) {
      for (const n of notes.filter((n) => under(n.path, [this.L.daily.folder]))) {
        const date = n.data.date || parseDateName(n.name, this.L.daily.name);
        if (!date) continue;
        for (const f of fields) {
          const v = Number(n.data[f]);
          if (n.data[f] !== "" && n.data[f] !== null && Number.isFinite(v)) (series[f.replace(/_/g, " ")] ||= []).push({ date: String(date).slice(0, 10), value: v });
        }
      }
    }
    // Clippings saved per day, from the clip dates.
    const perDay = {};
    for (const c of await this.clips()) if (/^\d{4}-\d{2}-\d{2}$/.test(c.saved)) perDay[c.saved] = (perDay[c.saved] || 0) + 1;
    if (Object.keys(perDay).length) series["Clippings saved"] = Object.entries(perDay).map(([date, value]) => ({ date, value }));
    for (const s of Object.values(series)) s.sort((a, b) => a.date.localeCompare(b.date));
    return series;
  }

  // ---------- "Needs you": one queue across the vault ----------

  async needs() {
    const [ppl, dec, iss, inbox, clips, drops] = await Promise.all([this.people(), this.decisions(), this.issues(), this.inboxNotes(), this.clips(), this.drops()]);
    const items = [];
    for (const p of ppl.filter((p) => p.bucket === "due")) items.push({ kind: "follow-up", label: "Follow-up due", title: p.name, sub: p.next_action, due: p.follow_up, path: p.path, person: p });
    for (const d of dec) items.push({ kind: "decision", label: d.kind === "approval" ? "Approval needed" : "Decision required", title: d.title, sub: d.summary, due: d.due, path: d.path, decision: d });
    for (const i of iss) items.push({ kind: "issue", label: `Open issue · ${i.severity}`, title: i.text.replace(/\*\*/g, "").split(/(?<=\.)\s/)[0].slice(0, 140), sub: i.text, due: i.due, path: i.path, id: i.id, severity: i.severity });
    const fileAfter = this.L.inbox?.fileAfterDays ?? 2;
    const shown = new Set(items.map((i) => i.path));
    for (const n of inbox.filter((n) => !shown.has(n.path))) items.push({ kind: "inbox", label: n.from && n.from !== this.L.standard.source ? `Inbox · from ${n.from}` : "Inbox · unfiled", title: n.title, sub: n.summary, path: n.path, age: n.age, overdue: n.age > fileAfter });
    const C = this.L.clippings;
    if (C.raw) {
      const unfiled = clips.filter((c) => c.topic === "Unfiled");
      const old = unfiled.filter((c) => c.age > (C.fileAfterDays ?? 2));
      if (old.length) items.push({ kind: "clip-backlog", label: "Clippings not filed", title: `${unfiled.length} clipped pages are waiting to be filed`, sub: `${old.length} are older than ${C.fileAfterDays ?? 2} days (oldest ${Math.max(...old.map((c) => c.age))} days), so the nightly filing job may not be running.`, path: old[0].path, count: unfiled.length });
    }
    for (const f of (drops.files || []).filter((f) => f.stuck)) items.push({ kind: "drop", label: "Dropped file stuck", title: f.name, sub: `In the drop folder for ${f.minutes} minutes; it should have gone to ${f.route}.`, path: null, file: f });
    const rank = { "follow-up": 0, decision: 1, issue: 2, inbox: 3, "clip-backlog": 4, drop: 4 };
    return items.sort((a, b) => (rank[a.kind] - rank[b.kind]) || ((a.kind === "issue" && b.kind === "issue") ? 0 : String(a.due || "9999").localeCompare(String(b.due || "9999"))));
  }

  async feed(scheduler) {
    const [needs, proj, clips, wfs, runs] = await Promise.all([this.needs(), this.projects(), this.clips(), scheduler.workflows(), scheduler.runs(1)]);
    const cards = [];
    for (const n of needs.slice(0, 3)) cards.push({ kind: "Needs you", title: n.title, body: n.sub, meta: n.label + (n.due ? ` · due ${n.due}` : ""), link: n.path, view: "inbox" });
    for (const p of proj.filter((p) => p.status === "active").slice(0, 3)) cards.push({ kind: "Project", title: p.next ? `${p.name}: ${p.next}` : p.name, body: p.summary, meta: `${p.progress}% · ${p.open} open`, link: p.path, view: "projects" });
    for (const c of clips.filter((c) => c.state === "later").concat(clips.filter((c) => c.state === "new")).slice(0, 3)) cards.push({ kind: "Worth knowing", title: c.title, body: c.summary, meta: [c.site, c.topic].filter(Boolean).join(" · "), link: c.path, view: "content" });
    const next = wfs.filter((w) => w.next).sort((a, b) => a.next.localeCompare(b.next))[0];
    if (next || runs[0]) cards.push({ kind: "Workflows", title: runs[0] ? `${runs[0].workflow}: last run ${runs[0].status}` : "No runs yet", body: next ? `Next up: ${next.name} at ${next.schedule}` : "Nothing scheduled.", meta: `${wfs.filter((w) => w.enabled).length} enabled`, link: runs[0]?.path || null, view: "workflows" });
    return cards;
  }
}
