# CLAUDE.md — BeanLab HQ

Self-hosted dashboard over an Obsidian vault, with a multi-provider agent and scheduled workflows.
See README.md for features, data flow, networking and setup; ROADMAP.md for what's next (keep it updated).

- No build step and no framework. Front end is `web/app.js` (vanilla JS with a small `h()` helper); server is plain `node:http`.
- Keep the only runtime dependency `@anthropic-ai/sdk`. Ask before adding packages.
- The vault is the source of truth. Store state in Markdown/frontmatter or `Metrics/metrics.csv`,
  never in a separate database. Keep the formats Obsidian-compatible (Tasks plugin syntax, `[[wikilinks]]`).
- Every file path that comes from a request or from the model goes through `Vault.resolve()`.
- Every vault write goes through `Vault.commit()` so the mirror guard (`server/mirror.js`) can send it to the
  laptop first or refuse it while read-only. Never write vault files with `fs` directly. HQ never writes to CouchDB.
- HQ reads the whole vault. Vault-specific knowledge (types, templates, daily-note name and headings, clipping
  folder, inbox, issues file, agent access rules) lives in the layout profile (`server/layout.js`), never in
  views or domain code. Find notes by frontmatter `type`, not folder; folders are only for creating notes.
- Views get their data from `server/domain.js`. Viewing must never write to the vault (no auto-created notes).
- Agent tools go through `agentAccess()`; clipped pages are untrusted data. Keep the `numbered-para` rules in step
  with the real vault's `AGENTS.md` when it changes.
- Providers live in `server/providers.js`: Claude through the SDK; Nous, llama.cpp and Hermes Agent through the
  fetch-based OpenAI-compatible client. Each keeps its own native, append-only history; for Claude, push
  `response.content` back unchanged (thinking blocks included).
- The server binds 127.0.0.1; on the LXC, `tailscale serve` is the only way in (HTTPS, tailnet only).
- Any HTML built from note content must go through `inline()` / `markdown()` in `app.js`, which escape first.
- `vault/` holds sample data. Don't put real personal data, secrets, tailnet names or IPs in this repo
  (use placeholders like `your-tailnet`); the repo may be shared.
- After UI changes, refresh the screenshots in `docs/images/` (README uses them).
- Run `npm test` before committing. To check the UI, start the server against a copy of the vault
  (`HQ_VAULT=/tmp/vault-copy npm start`) so sample notes aren't modified.
