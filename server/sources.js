// Where the vault comes from. HQ keeps a local mirror (see mirror.js) and fills it from one of these:
//
//   ObsidianRestSource  the live vault, through the Obsidian "Local REST API" plugin (read + write)
//   LiveSyncSource      the latest Self-hosted LiveSync data in CouchDB (read-only; HQ never writes here)
//
// Both only deal with the note types HQ uses (.md and .csv).

const WANT = /\.(md|csv)$/i;
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

export class SourceError extends Error {}
export class EncryptedVaultError extends SourceError {}

function withPrefix(path, folder) {
  if (!folder) return path;
  return path.startsWith(folder + "/") ? path.slice(folder.length + 1) : null;
}

export class ObsidianRestSource {
  /** @param {{ baseURL: string, apiKey: string, folder?: string, fetchImpl?: typeof fetch, concurrency?: number }} o */
  constructor({ baseURL, apiKey, folder = "", fetchImpl, concurrency = 6 }) {
    this.id = "obsidian";
    this.label = "Obsidian (live)";
    this.writable = true;
    this.baseURL = String(baseURL).replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.folder = folder.replace(/^\/+|\/+$/g, "");
    this.fetch = fetchImpl || globalThis.fetch;
    this.concurrency = concurrency;
  }

  async req(path, init = {}, timeout = 10000) {
    const res = await this.fetch(`${this.baseURL}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.apiKey}`, ...(init.headers || {}) },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok && res.status !== 404) throw new SourceError(`Obsidian API ${init.method || "GET"} ${path}: HTTP ${res.status}`);
    return res;
  }

  remote(rel) {
    return this.folder ? `${this.folder}/${rel}` : rel;
  }

  async health() {
    const res = await this.req("/", {}, 5000);
    const body = await res.json();
    if (!body.authenticated) throw new SourceError("Obsidian API key was rejected");
    return { ok: true, version: body.versions?.self || body.manifest?.version };
  }

  /** @returns {Promise<Map<string, {mtime:number, size:number}|null>>} rel path -> stat (null when unknown) */
  async list() {
    const out = new Map();
    const walk = async (dir) => {
      const res = await this.req(`/vault/${enc(dir)}`);
      if (res.status === 404) return;
      const { files = [] } = await res.json();
      for (const name of files) {
        const full = dir + name;
        if (name.endsWith("/")) {
          if (!name.startsWith(".")) await walk(full);
        } else if (WANT.test(name)) {
          const rel = withPrefix(full, this.folder);
          if (rel) out.set(rel, null);
        }
      }
    };
    await walk(this.folder ? `${this.folder}/` : "");
    // Stats in one request when the plugin's JsonLogic search exposes them; otherwise per file during pull.
    try {
      const res = await this.req("/search/", { method: "POST", headers: { "content-type": "application/vnd.olrapi.jsonlogic+json" }, body: JSON.stringify({ var: "stat.mtime" }) }, 20000);
      if (res.ok) {
        for (const hit of await res.json()) {
          const rel = withPrefix(hit.filename, this.folder);
          if (rel && out.has(rel) && typeof hit.result === "number") out.set(rel, { mtime: hit.result, size: -1 });
        }
      }
    } catch { /* fall back to per-file stats */ }
    return out;
  }

  async read(rel) {
    const p = this.remote(rel);
    const res = await this.req(`/vault/${enc(p)}`, { headers: { accept: "application/vnd.olrapi.note+json" } });
    if (res.status === 404) return null;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("json")) {
      const note = await res.json();
      return { content: note.content ?? "", mtime: note.stat?.mtime ?? Date.now() };
    }
    return { content: await res.text(), mtime: Date.now() };
  }

  async write(rel, content) {
    const res = await this.req(`/vault/${enc(this.remote(rel))}`, {
      method: "PUT",
      headers: { "content-type": rel.endsWith(".csv") ? "text/csv" : "text/markdown" },
      body: content,
    });
    if (res.status === 404) throw new SourceError(`Obsidian API refused to write ${rel}`);
  }

  async remove(rel) {
    await this.req(`/vault/${enc(this.remote(rel))}`, { method: "DELETE" });
  }
}

export class LiveSyncSource {
  /** @param {{ url: string, db: string, user: string, password: string, folder?: string, fetchImpl?: typeof fetch }} o */
  constructor({ url, db, user, password, folder = "", fetchImpl }) {
    this.id = "livesync";
    this.label = "LiveSync (latest synced copy)";
    this.writable = false;
    this.base = `${String(url).replace(/\/+$/, "")}/${encodeURIComponent(db)}`;
    this.auth = "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
    this.folder = folder.replace(/^\/+|\/+$/g, "");
    this.fetch = fetchImpl || globalThis.fetch;
  }

  async req(path, init = {}, timeout = 30000) {
    const res = await this.fetch(`${this.base}${path}`, {
      ...init,
      headers: { authorization: this.auth, accept: "application/json", ...(init.headers || {}) },
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new SourceError(`CouchDB ${path.split("?")[0] || "/"}: HTTP ${res.status}`);
    return res.json();
  }

  async health() {
    const info = await this.req("", {}, 5000);
    return { ok: true, docs: info.doc_count };
  }

  // Metadata docs are vault files; skip chunks (h:), hidden-file/customisation sync (i:, ix:), plugin data (ps:).
  static isFileDoc(doc) {
    const id = doc._id || "";
    return !id.startsWith("_design/") && !/^(h:|i:|ix:|ps:)/.test(id) && (doc.type === "plain" || doc.type === "newnote") && typeof doc.path === "string";
  }

  /**
   * Changes since `since`. Returns { seq, files: [{ rel, deleted, mtime, content? }] } for wanted files.
   * Content is rebuilt from chunks in order: "plain" chunks are literal text, "newnote" chunks are base64.
   */
  async changes(since = "0") {
    const data = await this.req(`/_changes?include_docs=true&style=main_only&since=${encodeURIComponent(since)}`, {}, 120000);
    const metas = [];
    for (const row of data.results || []) {
      const doc = row.doc;
      if (!doc) continue;
      if (row.deleted || doc._deleted) {
        // Tombstones have no path; only meaningful when the id is the plain path.
        const rel = withPrefix(String(row.id).replace(/^\//, ""), this.folder);
        if (rel && WANT.test(rel) && !/^(h:|i:|ix:|ps:|f:)/.test(row.id)) metas.push({ rel, deleted: true, mtime: Date.now() });
        continue;
      }
      if (!LiveSyncSource.isFileDoc(doc)) continue;
      if (doc.path.startsWith("/\\:") || doc.path.startsWith("%")) throw new EncryptedVaultError("This LiveSync database uses end-to-end encryption; HQ can't read it.");
      const rel = withPrefix(doc.path.replace(/^\//, ""), this.folder);
      if (!rel || !WANT.test(rel)) continue;
      metas.push({ rel, deleted: !!doc.deleted, mtime: doc.mtime || Date.now(), type: doc.type, children: doc.children || [] });
    }
    // Fetch all needed chunks in batches.
    const need = [...new Set(metas.filter((m) => !m.deleted).flatMap((m) => m.children))];
    const chunks = new Map();
    for (let i = 0; i < need.length; i += 200) {
      const res = await this.req("/_all_docs?include_docs=true", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys: need.slice(i, i + 200) }) });
      for (const row of res.rows || []) if (row.doc) chunks.set(row.key, row.doc);
    }
    const files = [];
    for (const m of metas) {
      if (m.deleted) { files.push({ rel: m.rel, deleted: true, mtime: m.mtime }); continue; }
      const parts = [];
      let missing = false;
      for (const id of m.children) {
        const c = chunks.get(id);
        if (!c || typeof c.data !== "string") { missing = true; break; }
        // Chunk ids with "h:+" carry encryption material (E2EE); HQ can't decrypt those.
        if (id.startsWith("h:+") || c.e_) throw new EncryptedVaultError("This LiveSync database uses end-to-end encryption; HQ can't read it.");
        parts.push(c.data);
      }
      if (missing) continue; // chunks not replicated yet; pick it up next round
      const content = m.type === "newnote" ? Buffer.concat(parts.map((p) => Buffer.from(p, "base64"))).toString("utf8") : parts.join("");
      files.push({ rel: m.rel, deleted: false, mtime: m.mtime, content });
    }
    return { seq: data.last_seq, files };
  }
}

/**
 * A plain folder holding a copy of the vault, e.g. an SMB/NFS share bind-mounted read-only into the
 * container. Works regardless of LiveSync encryption because it reads the files Obsidian wrote.
 */
export class FolderSource {
  /**
   * @param {{ dir: string, folder?: string, label?: string, writable?: boolean }} o
   *   writable: the folder IS the vault (e.g. the NAS share the laptop opens), so HQ may write to it
   *   when the Obsidian API is unreachable.
   */
  constructor({ dir, folder = "", label = "Vault share", writable = false }) {
    this.id = "folder";
    this.label = label;
    this.writable = !!writable;
    this.dir = String(dir).replace(/\/+$/, "");
    this.folder = folder.replace(/^\/+|\/+$/g, "");
  }

  get root() {
    return this.folder ? `${this.dir}/${this.folder}` : this.dir;
  }

  async health() {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(this.root).catch((e) => { throw new SourceError(`vault share not readable: ${e.code || e.message}`); });
    // An unmounted mount point is an empty directory; don't mistake it for an empty vault.
    if (!entries.some((n) => !n.startsWith("."))) throw new SourceError("vault share is empty (not mounted?)");
    return { ok: true };
  }

  async list() {
    const { readdir, stat } = await import("node:fs/promises");
    const out = new Map();
    const walk = async (d, rel) => {
      for (const e of await readdir(d, { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(`${d}/${e.name}`, r);
        else if (WANT.test(e.name)) { const s = await stat(`${d}/${e.name}`); out.set(r, { mtime: s.mtimeMs, size: s.size }); }
      }
    };
    await walk(this.root, "");
    return out;
  }

  async read(rel) {
    const { readFile, stat } = await import("node:fs/promises");
    const abs = `${this.root}/${rel}`;
    if (rel.split("/").some((s) => s === ".." || s.startsWith("."))) return null;
    try { return { content: await readFile(abs, "utf8"), mtime: (await stat(abs)).mtimeMs }; } catch { return null; }
  }

  abs(rel) {
    if (!this.writable) throw new SourceError(`${this.label} is read-only`);
    if (typeof rel !== "string" || !rel || rel.split("/").some((s) => !s || s === ".." || s.startsWith("."))) throw new SourceError(`refusing to write ${rel}`);
    return `${this.root}/${rel}`;
  }

  /** Write via a temp file + rename so Obsidian or git never see a half-written note. */
  async write(rel, content) {
    const { mkdir, writeFile, rename } = await import("node:fs/promises");
    const abs = this.abs(rel);
    await mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
    const tmp = `${abs.slice(0, abs.lastIndexOf("/"))}/.hq-${process.pid}-${Date.now()}.tmp`;
    await writeFile(tmp, content, "utf8");
    await rename(tmp, abs);
  }

  async remove(rel) {
    const { unlink } = await import("node:fs/promises");
    await unlink(this.abs(rel)).catch((e) => { if (e.code !== "ENOENT") throw e; });
  }
}
