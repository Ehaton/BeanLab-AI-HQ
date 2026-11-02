// Keeps HQ's local vault directory in step with the real vault.
//
// Each cycle picks the best source that answers:
//   live      Obsidian Local REST API on the laptop. HQ's writes go to the laptop first, then the mirror.
//   fallback  LiveSync's CouchDB copy (latest synced state, including edits from phones). Read-only.
//   cache     Neither answered: serve the last mirrored copy. Read-only.
// With no sources configured the directory is simply the vault (mode "local"), as before.
import fs from "node:fs/promises";
import path from "node:path";

export class ReadOnlyError extends Error {
  constructor(mode) {
    super(mode === "fallback"
      ? "The laptop's Obsidian API isn't reachable, so HQ is showing a read-only copy of the vault. Changes are paused until the laptop is back."
      : "No vault source is reachable, so HQ is showing its last copy read-only.");
    this.status = 423;
  }
}

const WANT = /\.(md|csv)$/i;

export class VaultMirror {
  /**
   * @param {object} o
   * @param {object|null} o.primary    writable live source (Obsidian REST API)
   * @param {object[]} [o.fallbacks]   read-only sources tried in order (folder share, LiveSync)
   * @param {object|null} [o.fallback] single fallback (kept for compatibility)
   */
  constructor({ dir, primary = null, fallback = null, fallbacks = [], intervalMs = 60_000, log = console.log }) {
    this.dir = path.resolve(dir);
    this.primary = primary;
    this.fallbacks = [...fallbacks, fallback].filter(Boolean);
    this.intervalMs = intervalMs;
    this.log = log;
    this.statePath = path.join(this.dir, ".hq-mirror.json");
    this.state = { mode: primary || this.fallbacks.length ? "cache" : "local", source: null, lastSync: null, lastError: null, seq: "0", files: 0 };
    this.syncing = null;
    this.timer = null;
  }

  get fallback() {
    return this.fallbacks[0] || null;
  }

  get enabled() {
    return !!(this.primary || this.fallbacks.length);
  }

  /** The source HQ is reading from right now; writes go to it when it accepts them. */
  get writer() {
    if (this.state.mode === "live") return this.primary;
    if (this.state.mode === "fallback" && this.active?.writable) return this.active;
    return null;
  }

  get writable() {
    return !this.enabled || !!this.writer;
  }

  status() {
    const { mode, source, lastSync, lastError, files } = this.state;
    return { mode, source, lastSync, lastError, files, writable: this.writable, sources: { primary: this.primary?.label || null, fallback: this.fallback?.label || null, fallbacks: this.fallbacks.map((f) => f.label) } };
  }

  async load() {
    await fs.mkdir(this.dir, { recursive: true });
    try { Object.assign(this.state, JSON.parse(await fs.readFile(this.statePath, "utf8")), { mode: this.enabled ? "cache" : "local" }); } catch { /* first run */ }
  }

  async save() {
    const { seq, lastSync, source } = this.state;
    await fs.writeFile(this.statePath, JSON.stringify({ seq, lastSync, source }, null, 1));
  }

  start() {
    if (!this.enabled) return;
    const tick = () => this.sync().catch(() => {});
    tick();
    this.timer = setInterval(tick, this.intervalMs);
  }

  stop() {
    clearInterval(this.timer);
  }

  /** One sync cycle; concurrent callers share the same run. */
  sync() {
    if (!this.syncing) this.syncing = this._sync().finally(() => (this.syncing = null));
    return this.syncing;
  }

  async _sync() {
    const errors = [];
    if (this.primary) {
      try {
        await this.primary.health();
        const n = await this.pullListing(this.primary);
        this.active = this.primary;
        return this.done("live", this.primary.label, n);
      } catch (e) { errors.push(`${this.primary.label}: ${e.message}`); }
    }
    for (const fb of this.fallbacks) {
      try {
        await fb.health();
        const n = typeof fb.changes === "function" ? await this.pullLiveSync(fb) : await this.pullListing(fb);
        this.active = fb;
        return this.done("fallback", fb.label, n, errors.join("; ") || null);
      } catch (e) { errors.push(`${fb.label}: ${e.message}`); }
    }
    const prev = this.state.mode;
    this.active = null;
    Object.assign(this.state, { mode: "cache", lastError: errors.join("; ") });
    if (prev !== "cache") this.log(`vault mirror: no source reachable, serving last copy read-only (${this.state.lastError})`);
    return this.status();
  }

  async done(mode, source, changed, lastError = null) {
    const prev = this.state.mode;
    Object.assign(this.state, { mode, source, lastSync: new Date().toISOString(), lastError, files: (await this.localFiles()).size });
    await this.save();
    if (prev !== mode) this.log(`vault mirror: now ${mode} from ${source}`);
    if (changed) this.log(`vault mirror: ${changed} file(s) updated from ${source}`);
    return this.status();
  }

  async localFiles() {
    const out = new Map();
    const walk = async (d) => {
      let entries;
      try { entries = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const abs = path.join(d, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (WANT.test(e.name)) out.set(path.relative(this.dir, abs).split(path.sep).join("/"), (await fs.stat(abs)).mtimeMs);
      }
    };
    await walk(this.dir);
    return out;
  }

  abs(rel) {
    const abs = path.resolve(this.dir, rel);
    if (!abs.startsWith(this.dir + path.sep)) throw new Error(`refusing to mirror path outside the vault: ${rel}`);
    return abs;
  }

  async put(rel, content, mtime) {
    const abs = this.abs(rel);
    let cur = null;
    try { cur = await fs.readFile(abs, "utf8"); } catch { /* new */ }
    if (cur !== content) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, "utf8");
    }
    if (mtime) { const t = new Date(mtime); await fs.utimes(abs, t, t).catch(() => {}); }
    return cur !== content;
  }

  async remove(rel) {
    try { await fs.unlink(this.abs(rel)); return true; } catch { return false; }
  }

  async pullRest() {
    return this.pullListing(this.primary);
  }

  /** Pull from any source with list() + read(): the Obsidian API or a folder share. */
  async pullListing(src) {
    const remote = await src.list();
    const local = await this.localFiles();
    let changed = 0;
    const queue = [...remote.entries()].filter(([rel, stat]) => !(stat && local.has(rel) && Math.abs(local.get(rel) - stat.mtime) < 1000));
    const workers = Array.from({ length: src.concurrency || 6 }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const note = await src.read(item[0]);
        if (note && (await this.put(item[0], note.content, item[1]?.mtime || note.mtime))) changed++;
      }
    });
    await Promise.all(workers);
    // Deletions, guarded against a bad listing wiping the mirror.
    if (remote.size > 0 || local.size < 5) {
      for (const rel of local.keys()) if (!remote.has(rel) && (await this.remove(rel))) changed++;
    }
    return changed;
  }

  async pullLiveSync(src = this.fallbacks.find((f) => typeof f.changes === "function")) {
    const { seq, files } = await src.changes(this.state.seq || "0");
    let changed = 0;
    for (const f of files) {
      if (f.deleted) { if (await this.remove(f.rel)) changed++; }
      else if (await this.put(f.rel, f.content, f.mtime)) changed++;
    }
    this.state.seq = String(seq ?? this.state.seq);
    return changed;
  }

  // ---- write guard used by Vault ----

  /** The writer just failed: stop writing until the next sync finds a working source. */
  writeFailed(e) {
    this.state.mode = "cache";
    this.state.lastError = e.message;
    this.active = null;
    throw new ReadOnlyError("cache");
  }

  /** Before a read-modify-write: refuse when read-only, and refresh the file from the real vault so we edit the latest. */
  async prepare(rel) {
    if (!this.enabled) return;
    const w = this.writer;
    if (!w) throw new ReadOnlyError(this.state.mode);
    try {
      const note = await w.read(rel);
      if (note) await this.put(rel, note.content, note.mtime);
    } catch (e) { this.writeFailed(e); }
  }

  /** Write to the real vault first (Obsidian API, or the vault share while the laptop is away); then the mirror. */
  async commit(rel, content, writeLocal) {
    if (!this.enabled) return writeLocal();
    const w = this.writer;
    if (!w) throw new ReadOnlyError(this.state.mode);
    try { await w.write(rel, content); } catch (e) { this.writeFailed(e); }
    return writeLocal();
  }

  /** Delete a note from the real vault first, then the mirror (Vault.remove). Not to be confused with remove(), which only drops a mirror copy. */
  async removeNote(rel, removeLocal) {
    if (!this.enabled) return removeLocal();
    const w = this.writer;
    if (!w) throw new ReadOnlyError(this.state.mode);
    try { await w.remove(rel); } catch (e) { this.writeFailed(e); }
    return removeLocal();
  }
}
