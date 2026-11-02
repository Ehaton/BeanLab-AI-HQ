# Contributing

Thanks for taking a look. BeanLab HQ is a small, dependency-light project; please keep it that way.

## Running it

```bash
npm install
```

```bash
npm start          # http://localhost:8787 with the sample vault
```

```bash
npm test           # node:test, no network needed
```

To try a change against a vault, point `HQ_VAULT` at a **copy** so real notes aren't modified.

## Ground rules

- **No build step, no framework.** The front end is `web/app.js` (vanilla JS with a small `h()` helper); the server is `node:http`.
- **One runtime dependency** (`@anthropic-ai/sdk`). Open an issue before adding another.
- **The vault is the source of truth.** State lives in Markdown/frontmatter (or a CSV), never in a separate database. Keep formats Obsidian-compatible.
- **Vault-specific knowledge goes in a layout profile** (`server/layout.js`), not in views or domain code. Find notes by `type`, not folder.
- **Viewing never writes.** Every write goes through `Vault.commit()`; every model-supplied path through `Vault.resolve()` and `agentAccess()`.
- **Escape before rendering.** HTML built from note content goes through `inline()` / `markdown()` in `app.js`.
- **Don't commit personal data** (real notes, tailnet names, IPs, keys). Use placeholders like `your-tailnet`.
- After UI changes, refresh the screenshots in `docs/images/`.

`CLAUDE.md` holds the same rules for AI coding agents.

## Pull requests

Keep them focused, add or update tests for behaviour changes, and describe what you checked by hand (for UI changes, a screenshot helps).
