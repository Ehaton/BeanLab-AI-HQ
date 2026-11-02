# Changelog

All notable changes. Versions follow [semver](https://semver.org/) loosely while this is pre-1.0.

## 0.3.0 (2026-11-02)

**Fits your vault instead of imposing one**
- Vault layout profiles (`HQ_LAYOUT`): `sample` and `numbered-para`, overridable with `HQ_LAYOUT_FILE`. Notes are found by frontmatter `type` wherever they're filed; new notes come from the vault's own Templater templates.
- Daily plan in the vault's daily notes (custom name format and headings); notes are never created just by viewing.
- Needs you: one queue of follow-ups, decisions, an Open Issues checklist, unfiled inbox notes, a clipping-backlog alert and stuck dropped files.
- Content: Web Clipper pages by topic folder, an Unfiled queue, search, a reading list kept in its own note, and a drop-folder panel.
- Metrics from daily-note fields and clippings per day; graph colours from the vault's own legend, stable on large vaults.
- Agent rules per area (deny / personal = chat only / read-only / untrusted clippings); required frontmatter enforced on new notes.
- Writable vault-share fallback (`HQ_FALLBACK_WRITABLE=1`): keep writing while the laptop is away, when the share *is* the vault.
- Frontmatter edits only touch changed keys; tasks skip archive, templates and clipped pages.
- Subtle ambient backdrop (colour glows + fading dot grid) and panel finish, in both themes.
- CI, changelog, contributing and security docs, package metadata.

## 0.2.0 (2026-11-02)

**Providers, sources, and tailnet deployment**
- Providers: Claude (Anthropic SDK), Nous Portal, llama.cpp and Hermes Agent (OpenAI-compatible, fetch-based); picker in the agent drawer.
- Vault mirror: Obsidian Local REST API (live, write-through) with fallbacks to a vault share folder and LiveSync CouchDB (read-only); source pill in the top bar.
- Whole-vault reading with HQ's own folders under `HQ_HOME`.
- HTTPS-only on the tailnet: binds 127.0.0.1, published with `tailscale serve`; Debian LXC installer and hardened systemd unit.
- README with data-flow and networking diagrams, screenshots, roadmap, MIT license.

## 0.1.0 (2026-11-02)

**First version**
- Dashboard over an Obsidian vault: Home feed, Today, Needs you, Content, Metrics, Projects, People, Workflows, Graph, Vault; command palette and keyboard shortcuts.
- Claude agent with vault tools; scheduled workflows with run receipts; sample vault; Docker Compose.
