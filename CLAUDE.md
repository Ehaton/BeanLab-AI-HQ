# CLAUDE.md — BeanLab HQ

Local-first dashboard over an Obsidian vault, with a Claude agent and scheduled workflows.
See README.md for features and layout.

- No build step and no framework. Front end is `web/app.js` (vanilla JS with a small `h()` helper); server is plain `node:http`.
- Keep the only runtime dependency `@anthropic-ai/sdk`. Ask before adding packages.
- The vault is the source of truth. Store state in Markdown/frontmatter or `Metrics/metrics.csv`,
  never in a separate database. Keep the formats Obsidian-compatible (Tasks plugin syntax, `[[wikilinks]]`).
- Every file path that comes from a request or from the model goes through `Vault.resolve()`.
- Providers live in `server/providers.js`: Claude through the SDK; Nous, llama.cpp and Hermes Agent through the
  fetch-based OpenAI-compatible client. Each keeps its own native, append-only history; for Claude, push
  `response.content` back unchanged (thinking blocks included).
- The server binds 127.0.0.1; on the LXC, `tailscale serve` is the only way in (HTTPS, tailnet only).
- Any HTML built from note content must go through `inline()` / `markdown()` in `app.js`, which escape first.
- `vault/` holds sample data. Don't put real personal data or secrets in this repo.
- Run `npm test` before committing. To check the UI, start the server against a copy of the vault
  (`HQ_VAULT=/tmp/vault-copy npm start`) so sample notes aren't modified.
