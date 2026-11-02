// BeanLab HQ server: serves the dashboard and a JSON API over the vault. Only dependency: the Anthropic SDK.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Vault, FOLDERS, isoDate, dailyTemplate, parseTaskLine } from "./vault.js";
import { Agent } from "./agent.js";
import { Scheduler } from "./scheduler.js";
import { VaultMirror, ReadOnlyError } from "./mirror.js";
import { ObsidianRestSource, LiveSyncSource, FolderSource } from "./sources.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, "../web");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1"; // front it with `tailscale serve` for HTTPS on the tailnet
const TOKEN = process.env.HQ_TOKEN || "";
const OWNER = process.env.HQ_OWNER || "Chad";

const VAULT_DIR = process.env.HQ_VAULT || path.resolve(here, "../vault");
const env = process.env;
// Optional: mirror the real vault from the laptop's Obsidian API, falling back to LiveSync's CouchDB copy.
const mirror = new VaultMirror({
  dir: VAULT_DIR,
  intervalMs: Number(env.HQ_SYNC_SECONDS || 60) * 1000,
  primary: env.OBSIDIAN_API_URL && env.OBSIDIAN_API_KEY
    ? new ObsidianRestSource({ baseURL: env.OBSIDIAN_API_URL, apiKey: env.OBSIDIAN_API_KEY, folder: env.HQ_VAULT_FOLDER || "" })
    : null,
  // Read-only fallbacks, tried in order: a plain copy of the vault (e.g. an SMB share), then LiveSync.
  fallbacks: [
    env.HQ_FALLBACK_DIR ? new FolderSource({ dir: env.HQ_FALLBACK_DIR, folder: env.HQ_VAULT_FOLDER || "", label: env.HQ_FALLBACK_LABEL || "Vault share" }) : null,
    env.LIVESYNC_URL && env.LIVESYNC_DB && env.LIVESYNC_USER
      ? new LiveSyncSource({ url: env.LIVESYNC_URL, db: env.LIVESYNC_DB, user: env.LIVESYNC_USER, password: env.LIVESYNC_PASSWORD || "", folder: env.HQ_VAULT_FOLDER || "" })
      : null,
  ].filter(Boolean),
});
const vault = new Vault(VAULT_DIR, { guard: mirror.enabled ? mirror : null });
const agent = new Agent(vault);
const scheduler = new Scheduler(vault, agent);

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

// ---------------- domain helpers ----------------

const todayStr = () => isoDate(new Date());
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);

async function ensureDaily(date = todayStr()) {
  const rel = `${FOLDERS.daily}/${date}.md`;
  if (!(await vault.exists(rel))) await vault.write(rel, dailyTemplate(date));
  return rel;
}

async function planFor(date = todayStr()) {
  let rel = `${FOLDERS.daily}/${date}.md`;
  try { rel = await ensureDaily(date); } catch (e) { if (!(e instanceof ReadOnlyError)) throw e; }
  const note = await vault.read(rel).catch(() => null);
  if (!note) return { file: rel, items: [] };
  const lines = note.raw.split("\n");
  const start = lines.findIndex((l) => /^##\s+Plan/i.test(l));
  if (start < 0) return { file: rel, items: [] };
  const items = [];
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    const t = parseTaskLine(lines[i]);
    if (t) items.push({ ...t, id: `${rel}#${i + 1}`, origin: /\[\[([^\]]+)\]\]/.exec(lines[i])?.[1] || null });
  }
  return { file: rel, items };
}

async function addToPlan(text, origin) {
  const rel = await ensureDaily();
  const raw = (await vault.read(rel)).raw;
  const lines = raw.split("\n");
  let start = lines.findIndex((l) => /^##\s+Plan/i.test(l));
  if (start < 0) { lines.push("", "## Plan"); start = lines.length - 1; }
  let end = start + 1;
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  while (end > start + 1 && lines[end - 1].trim() === "") end--;
  const clean = String(text).replace(/\s*\[\[[^\]]+\]\]\s*$/, "").trim();
  lines.splice(end, 0, `- [ ] ${clean}${origin ? ` [[${origin}]]` : ""}`);
  await vault.write(rel, lines.join("\n"));
}

async function reorderPlan(ids) {
  const rel = await ensureDaily();
  const lines = (await vault.read(rel)).raw.split("\n");
  const start = lines.findIndex((l) => /^##\s+Plan/i.test(l));
  if (start < 0) return;
  let end = start + 1;
  while (end < lines.length && !/^##\s/.test(lines[end])) end++;
  const block = lines.slice(start + 1, end);
  const taskIdx = block.map((l, i) => (parseTaskLine(l) ? i : -1)).filter((i) => i >= 0);
  const byId = new Map(taskIdx.map((i) => [`${rel}#${start + 2 + i}`, block[i]]));
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  for (const [id, line] of byId) if (!ids.includes(id)) ordered.push(line);
  const rest = block.filter((_, i) => !taskIdx.includes(i) && block[i].trim() !== "");
  lines.splice(start + 1, end - start - 1, "", ...ordered, ...rest, "");
  await vault.write(rel, lines.join("\n"));
}

async function decisions() {
  const notes = await vault.listNotes(FOLDERS.decisions);
  const today = todayStr();
  return notes
    .map((n) => ({ path: n.path, title: n.data.title || n.name, kind: n.data.kind || "decision", status: n.data.status || "open", due: n.data.due || null, snoozed_until: n.data.snoozed_until || null, summary: firstPara(n.body), person: n.data.person || null, project: n.data.project || null }))
    .filter((d) => d.status === "open" || (d.status === "snoozed" && d.snoozed_until && d.snoozed_until <= today))
    .sort((a, b) => String(a.due || "9999").localeCompare(String(b.due || "9999")));
}

async function people() {
  const notes = await vault.listNotes(FOLDERS.people);
  const today = todayStr();
  return notes.map((n) => {
    const fu = n.data.follow_up || null;
    const bucket = !n.data.next_action ? "no-next-step" : !fu ? "needs-date" : fu <= today ? "due" : n.data.state === "waiting" ? "waiting" : "upcoming";
    return { path: n.path, name: n.name, org: n.data.org || "", role: n.data.role || "", next_action: n.data.next_action || "", follow_up: fu, state: n.data.state || "active", email: n.data.email || "", last_contact: n.data.last_contact || null, bucket, summary: firstPara(n.body) };
  }).sort((a, b) => String(a.follow_up || "9999").localeCompare(String(b.follow_up || "9999")));
}

async function projects() {
  const notes = await vault.listNotes(FOLDERS.projects);
  return notes.map((n) => {
    const tasks = n.raw.split("\n").map(parseTaskLine).filter(Boolean);
    const done = tasks.filter((t) => t.done).length;
    const progress = typeof n.data.progress === "number" ? n.data.progress : tasks.length ? Math.round((done / tasks.length) * 100) : 0;
    const next = tasks.find((t) => !t.done);
    return { path: n.path, name: n.name, status: n.data.status || "active", area: n.data.area || "", due: n.data.due || null, progress, open: tasks.length - done, total: tasks.length, next: next ? next.text : null, summary: firstPara(n.body) };
  });
}

async function signals() {
  const notes = await vault.listNotes(FOLDERS.signals);
  return notes.map((n) => ({ path: n.path, title: n.data.title || n.name, source: n.data.source || "", url: n.data.url || "", score: Number(n.data.score || 0), saved: n.data.saved || n.mtime.slice(0, 10), state: n.data.state || "new", tags: n.data.tags || [], summary: firstPara(n.body) }))
    .sort((a, b) => b.score - a.score);
}

function firstPara(body) {
  return (body || "").split("\n").filter((l) => l.trim() && !l.startsWith("#") && !/^\s*[-*] \[/.test(l)).slice(0, 2).join(" ").slice(0, 240);
}

async function suggestions() {
  const [tasks, plan] = await Promise.all([vault.listTasks(), planFor()]);
  const planned = new Set(plan.items.map((i) => i.text));
  const today = todayStr();
  return tasks
    .filter((t) => !t.file.startsWith(FOLDERS.daily + "/") && !planned.has(t.text))
    .map((t) => ({ ...t, weight: (t.priority === "high" ? 3 : 0) + (t.due ? (t.due <= today ? 4 : daysBetween(today, t.due) <= 3 ? 2 : 0) : 0) }))
    .sort((a, b) => b.weight - a.weight || String(a.due || "9999").localeCompare(String(b.due || "9999")))
    .slice(0, 8);
}

async function feed() {
  const [dec, proj, sig, ppl, wfs, runs] = await Promise.all([decisions(), projects(), signals(), people(), scheduler.workflows(), scheduler.runs(1)]);
  const cards = [];
  for (const d of dec.slice(0, 3)) cards.push({ kind: "Needs you", title: d.title, body: d.summary, meta: d.due ? `due ${d.due}` : "open", link: d.path, view: "inbox" });
  for (const p of proj.filter((p) => p.status === "active").slice(0, 3)) cards.push({ kind: "Project", title: p.next ? `${p.name}: ${p.next}` : p.name, body: p.summary, meta: `${p.progress}% · ${p.open} open`, link: p.path, view: "projects" });
  for (const p of ppl.filter((p) => p.bucket === "due").slice(0, 2)) cards.push({ kind: "Follow-up", title: `${p.name}: ${p.next_action}`, body: p.summary, meta: `follow up ${p.follow_up}`, link: p.path, view: "people" });
  for (const s of sig.filter((s) => s.state !== "archived").slice(0, 3)) cards.push({ kind: "Worth knowing", title: s.title, body: s.summary, meta: `${s.source}${s.score ? ` · ${s.score}×` : ""}`, link: s.path, view: "content" });
  const next = wfs.filter((w) => w.next).sort((a, b) => a.next.localeCompare(b.next))[0];
  if (next || runs[0]) cards.push({ kind: "Workflows", title: runs[0] ? `${runs[0].workflow}: last run ${runs[0].status}` : "No runs yet", body: next ? `Next up: ${next.name} at ${next.schedule}` : "Nothing scheduled.", meta: `${wfs.filter((w) => w.enabled).length} enabled`, link: runs[0]?.path || null, view: "workflows" });
  return cards;
}

// ---------------- http plumbing ----------------

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", "cache-control": "no-store", ...headers });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 2_000_000) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}

function authorized(req, url) {
  if (!TOKEN) return true;
  const given = req.headers["x-hq-token"] || url.searchParams.get("token") || "";
  const a = Buffer.from(String(given));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.slice(1);
  const abs = path.resolve(WEB, rel);
  if (!abs.startsWith(WEB + path.sep)) return send(res, 403, "forbidden");
  try {
    const data = await fs.readFile(abs);
    res.writeHead(200, { "content-type": MIME[path.extname(abs)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  } catch {
    send(res, 404, "not found");
  }
}

const routes = {
  "GET /api/source": () => mirror.status(),
  "POST /api/source/sync": () => mirror.sync(),
  "GET /api/status": async () => ({
    source: mirror.status(),
    owner: OWNER,
    agent: agent.enabled,
    providers: agent.describe(),
    model: agent.provider()?.model || null,
    auth: !!TOKEN,
    now: new Date().toISOString(),
    inbox: (await decisions()).length + (await people()).filter((p) => p.bucket === "due").length,
    workflows: (await scheduler.workflows()).filter((w) => w.enabled && w.schedule).length,
    vault: vault.root,
  }),
  "GET /api/feed": () => feed(),
  "GET /api/today": async (q) => {
    const date = q.get("date") || todayStr();
    const [plan, sugg, dec, ppl, proj, runs] = await Promise.all([planFor(date), suggestions(), decisions(), people(), projects(), scheduler.runs(5)]);
    const upcoming = [
      ...ppl.filter((p) => p.follow_up).map((p) => ({ date: p.follow_up, title: `${p.name}: ${p.next_action}`, kind: "follow-up", link: p.path })),
      ...proj.filter((p) => p.due).map((p) => ({ date: p.due, title: `${p.name} due`, kind: "project", link: p.path })),
    ].filter((u) => u.date >= date).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 6);
    return { date, plan, suggestions: sugg, waiting: dec.slice(0, 4), upcoming, runs };
  },
  "POST /api/plan": async (_q, b) => { await addToPlan(b.text, b.origin); return planFor(); },
  "POST /api/plan/order": async (_q, b) => { await reorderPlan(b.ids || []); return planFor(); },
  "GET /api/tasks": (q) => vault.listTasks({ includeDone: q.get("done") === "1" }),
  "POST /api/tasks": (_q, b) => vault.addTask(b.text, b),
  "POST /api/tasks/done": (_q, b) => vault.setTaskDone(b.id, b.done !== false),
  "GET /api/decisions": () => decisions(),
  "POST /api/decisions": async (_q, b) => {
    const patch = b.action === "resolve" ? { status: "resolved", resolved: todayStr(), resolution: b.note || null }
      : b.action === "snooze" ? { status: "snoozed", snoozed_until: b.until || isoDate(new Date(Date.now() + 2 * 86400000)) }
      : b.action === "reopen" ? { status: "open", snoozed_until: null } : null;
    if (!patch) throw Object.assign(new Error("action must be resolve, snooze or reopen"), { status: 400 });
    await vault.updateData(b.path, patch);
    if (b.note) await vault.append(b.path, `\n> ${todayStr()} · ${b.action}: ${b.note}`);
    return decisions();
  },
  "GET /api/people": () => people(),
  "POST /api/people": async (_q, b) => {
    const patch = {};
    for (const k of ["next_action", "follow_up", "state", "last_contact"]) if (k in b) patch[k] = b[k] === "" ? null : b[k];
    await vault.updateData(b.path, patch);
    if (b.log) await vault.append(b.path, `- ${todayStr()} ${b.log}`);
    return people();
  },
  "GET /api/projects": () => projects(),
  "POST /api/projects": async (_q, b) => {
    const name = String(b.name || "").replace(/[\\/:*?"<>|#^[\]]/g, "").trim();
    if (!name) throw Object.assign(new Error("name is required"), { status: 400 });
    const rel = `${FOLDERS.projects}/${name}.md`;
    if (await vault.exists(rel)) throw Object.assign(new Error("a project with that name exists"), { status: 409 });
    await vault.writeNote(rel, { type: "project", status: b.status || "active", area: b.area || "", due: b.due || "", created: todayStr() }, `# ${name}\n\n${b.summary || ""}\n\n## Tasks\n\n`);
    return projects();
  },
  "GET /api/signals": () => signals(),
  "POST /api/signals": async (_q, b) => {
    if (b.path) { await vault.updateData(b.path, { state: b.state }); return signals(); }
    const title = String(b.title || b.url || "").replace(/[\\/:*?"<>|#^[\]]/g, "").slice(0, 90).trim();
    if (!title) throw Object.assign(new Error("title or url is required"), { status: 400 });
    await vault.writeNote(`${FOLDERS.signals}/${title}.md`, { type: "signal", source: b.source || "capture", url: b.url || "", score: Number(b.score || 0), saved: todayStr(), state: "new" }, `# ${title}\n\n${b.note || ""}\n`);
    return signals();
  },
  "GET /api/metrics": () => vault.metrics(),
  "POST /api/metrics": async (_q, b) => { await vault.recordMetric(b.metric, b.value, b.date); return vault.metrics(); },
  "GET /api/workflows": async () => ({ workflows: await scheduler.workflows(), runs: await scheduler.runs() }),
  "POST /api/workflows": async (_q, b) => {
    const name = String(b.name || "").replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || `Automation ${Date.now()}`;
    await vault.writeNote(`${FOLDERS.workflows}/${name}.md`, { type: "workflow", description: b.description || "", schedule: b.schedule || "", days: b.days || "weekdays", enabled: true, ...(b.provider ? { provider: b.provider } : {}), ...(b.model ? { model: b.model } : {}) }, `${b.instruction || b.description || ""}\n`);
    return { workflows: await scheduler.workflows(), runs: await scheduler.runs() };
  },
  "POST /api/workflows/toggle": async (_q, b) => { await vault.updateData(b.path, { enabled: !!b.enabled }); return { workflows: await scheduler.workflows(), runs: await scheduler.runs() }; },
  "POST /api/workflows/run": (_q, b) => {
    if (!agent.enabled) throw Object.assign(new Error("Configure a model provider to run workflows."), { status: 503 });
    scheduler.run(b.path, "manual").catch((e) => console.error(e));
    return { started: true };
  },
  "GET /api/note": (q) => vault.read(q.get("path")),
  "PUT /api/note": async (_q, b) => ({ path: await vault.write(b.path, b.content) }),
  "GET /api/files": () => vault.listFiles(""),
  "GET /api/search": (q) => vault.search(q.get("q")),
  "GET /api/graph": () => vault.graph(),
  "GET /api/providers": () => agent.describe(),
  "GET /api/providers/models": async (q) => {
    const p = agent.provider(q.get("id"));
    if (!p) throw Object.assign(new Error("unknown provider"), { status: 404 });
    return p.models();
  },
  "POST /api/agent/reset": (_q, b) => { agent.reset(b.conversationId || "default"); return { ok: true }; },
};

async function handleAgent(req, res) {
  const body = await readBody(req);
  if (!agent.enabled) return send(res, 503, { error: "The agent is offline: configure a provider (ANTHROPIC_API_KEY, NOUS_API_KEY, LLAMACPP_BASE_URL or HERMES_AGENT_BASE_URL)." });
  if (body.provider && !agent.provider(body.provider)) return send(res, 400, { error: `provider "${body.provider}" is not configured` });
  if (!body.message) return send(res, 400, { error: "message is required" });
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  const emit = (ev) => res.write(JSON.stringify(ev) + "\n");
  try {
    await agent.run({ conversationId: body.conversationId || "default", providerId: body.provider || undefined, model: typeof body.model === "string" && body.model ? body.model : undefined, message: String(body.message), context: body.view ? `user is looking at the ${body.view} view` : "", emit });
  } catch (err) {
    emit({ type: "error", message: err.message });
  }
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (!url.pathname.startsWith("/api/")) return await serveStatic(res, url.pathname);
    if (!authorized(req, url)) return send(res, 401, { error: "unauthorized" });
    if (req.method === "POST" && url.pathname === "/api/agent") return await handleAgent(req, res);
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return send(res, 404, { error: "no such route" });
    const body = req.method === "GET" ? {} : await readBody(req);
    send(res, 200, (await handler(url.searchParams, body)) ?? { ok: true });
  } catch (err) {
    const status = err.status || (err.code === "ENOENT" ? 404 : /escapes|hidden|required|unknown|must|no task/.test(err.message) ? 400 : 500);
    if (status >= 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: err.message });
    else res.end();
  }
});

await mirror.load();
server.listen(PORT, HOST, () => {
  mirror.start();
  console.log(`BeanLab HQ on http://${HOST}:${PORT}  vault=${vault.root}  providers=${agent.enabled ? agent.describe().map((p) => `${p.id}${p.default ? "*" : ""}:${p.model || "auto"}`).join(",") : "none (agent offline)"}  auth=${TOKEN ? "token" : "none"}  vault-source=${mirror.enabled ? [mirror.primary?.id, ...mirror.fallbacks.map((f) => f.id)].filter(Boolean).join("->") : "local folder"}`);
  scheduler.start();
});
