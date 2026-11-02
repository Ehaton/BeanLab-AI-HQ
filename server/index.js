// BeanLab HQ server: serves the dashboard and a JSON API over the vault. Only dependency: the Anthropic SDK.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Vault, LAYOUT, isoDate } from "./vault.js";
import { Domain } from "./domain.js";
import { Agent } from "./agent.js";
import { Scheduler } from "./scheduler.js";
import { VaultMirror } from "./mirror.js";
import { ObsidianRestSource, LiveSyncSource, FolderSource } from "./sources.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(here, "../web");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1"; // front it with `tailscale serve` for HTTPS on the tailnet
const TOKEN = process.env.HQ_TOKEN || "";
const OWNER = process.env.HQ_OWNER || ""; // optional first name for the agent greeting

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
    env.HQ_FALLBACK_DIR ? new FolderSource({ dir: env.HQ_FALLBACK_DIR, folder: env.HQ_VAULT_FOLDER || "", label: env.HQ_FALLBACK_LABEL || "Vault share", writable: /^(1|true|yes)$/i.test(env.HQ_FALLBACK_WRITABLE || "") }) : null,
    env.LIVESYNC_URL && env.LIVESYNC_DB && env.LIVESYNC_USER
      ? new LiveSyncSource({ url: env.LIVESYNC_URL, db: env.LIVESYNC_DB, user: env.LIVESYNC_USER, password: env.LIVESYNC_PASSWORD || "", folder: env.HQ_VAULT_FOLDER || "" })
      : null,
  ].filter(Boolean),
});
const vault = new Vault(VAULT_DIR, { guard: mirror.enabled ? mirror : null });
const agent = new Agent(vault);
const scheduler = new Scheduler(vault, agent, { layout: LAYOUT });

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

// ---------------- domain ----------------
// Everything the views show comes from the vault through the layout profile (server/layout.js).
const domain = new Domain(vault, LAYOUT, { owner: OWNER || "owner" });
agent.domain = domain; // snapshot for tool-less providers (Hermes Agent)
const todayStr = () => isoDate(new Date());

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
  "POST /api/source/sync": async () => { const s = await mirror.sync(); domain.invalidate(); return s; },
  "GET /api/status": async () => ({
    source: mirror.status(),
    owner: OWNER,
    agent: agent.enabled,
    providers: agent.describe(),
    model: agent.provider()?.model || null,
    auth: !!TOKEN,
    now: new Date().toISOString(),
    inbox: (await domain.needs()).length,
    workflows: (await scheduler.workflows()).filter((w) => w.enabled && w.schedule).length,
    vault: vault.root,
    layout: { name: LAYOUT.name, home: LAYOUT.home, planHeading: LAYOUT.daily.planHeading, dailyFolder: LAYOUT.daily.folder, clippings: LAYOUT.clippings.folder, drops: !!LAYOUT.dropDir, rawClips: !!LAYOUT.clippings.raw },
  }),
  "GET /api/layout": () => LAYOUT,
  "GET /api/feed": () => domain.feed(scheduler),
  "GET /api/today": async (q) => {
    const date = q.get("date") || todayStr();
    const [plan, sugg, needs, ppl, proj, dec, runs] = await Promise.all([domain.planFor(date), domain.suggestions(), domain.needs(), domain.people(), domain.projects(), domain.decisions(), scheduler.runs(5)]);
    const upcoming = [
      ...ppl.filter((p) => p.follow_up).map((p) => ({ date: p.follow_up, title: `${p.name}: ${p.next_action}`, kind: "follow-up", link: p.path })),
      ...proj.filter((p) => p.due && !["completed", "done", "retired"].includes(p.status)).map((p) => ({ date: String(p.due), title: `${p.name} due`, kind: p.kind || "project", link: p.path })),
      ...dec.filter((d) => d.due).map((d) => ({ date: String(d.due), title: d.title, kind: "decision", link: d.path })),
    ].filter((u) => u.date >= date).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8);
    return { date, plan, suggestions: sugg, waiting: needs.slice(0, 5), upcoming, runs };
  },
  "POST /api/plan": (_q, b) => domain.addToPlan(b.text, b.origin),
  "POST /api/plan/order": (_q, b) => domain.reorderPlan(b.ids || []),
  "GET /api/tasks": (q) => vault.listTasks({ includeDone: q.get("done") === "1" }),
  "POST /api/tasks": async (_q, b) => { const r = await vault.addTask(b.text, b); domain.invalidate(); return r; },
  "POST /api/tasks/done": async (_q, b) => { const r = await vault.setTaskDone(b.id, b.done !== false); domain.invalidate(); return r; },
  "GET /api/needs": () => domain.needs(),
  "GET /api/decisions": () => domain.decisions(),
  "POST /api/decisions": async (_q, b) => { await domain.actOnDecision(b); return domain.decisions(); },
  "GET /api/people": () => domain.people(),
  "POST /api/people": async (_q, b) => {
    const patch = {};
    for (const k of ["next_action", "follow_up", "state", "last_contact"]) if (k in b) patch[k] = b[k] === "" ? null : b[k];
    if (LAYOUT.standard.required.includes("updated")) patch.updated = todayStr();
    await vault.updateData(b.path, patch);
    if (b.log) await vault.append(b.path, `- ${todayStr()} ${b.log}`);
    domain.invalidate();
    return domain.people();
  },
  "GET /api/projects": () => domain.projects(),
  "POST /api/projects": async (_q, b) => { await domain.createProject(b); return domain.projects(); },
  "GET /api/signals": () => domain.clips(),
  "POST /api/signals": async (_q, b) => {
    if (b.path) await domain.setClipState(b.path, b.state);
    else await domain.capture(b);
    return domain.clips();
  },
  "GET /api/drops": () => domain.drops(),
  "GET /api/metrics": () => domain.metrics(),
  "POST /api/metrics": async (_q, b) => { await vault.recordMetric(b.metric, b.value, b.date); domain.invalidate(); return domain.metrics(); },
  "GET /api/workflows": async () => ({ workflows: await scheduler.workflows(), runs: await scheduler.runs() }),
  "POST /api/workflows": async (_q, b) => {
    await scheduler.create(b);
    domain.invalidate();
    return { workflows: await scheduler.workflows(), runs: await scheduler.runs() };
  },
  "POST /api/workflows/toggle": async (_q, b) => { await vault.updateData(b.path, { enabled: !!b.enabled }); return { workflows: await scheduler.workflows(), runs: await scheduler.runs() }; },
  "POST /api/workflows/run": (_q, b) => {
    if (!agent.enabled) throw Object.assign(new Error("Configure a model provider to run workflows."), { status: 503 });
    scheduler.run(b.path, "manual").catch((e) => console.error(e));
    return { started: true };
  },
  "GET /api/note": (q) => vault.read(q.get("path")),
  "PUT /api/note": async (_q, b) => { const r = { path: await vault.write(b.path, b.content) }; domain.invalidate(); return r; },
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
