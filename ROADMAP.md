# Roadmap

What's done, what's next, and known limitations. Ideas and pull requests welcome (see [CONTRIBUTING](CONTRIBUTING.md)).

## Next

- [ ] **Move/file notes from HQ**: inbox → home folder per the vault's standards, through the Obsidian API's move so links stay intact
- [ ] **Full-page capture**: fetch and convert a link's article text like Web Clipper (today HQ saves the link; Web Clipper adds the text)
- [ ] **TaskNotes support**: show TaskNotes task notes (status/priority/due frontmatter) alongside checkbox tasks
- [ ] **Weekly review** workflow from the vault's weekly-review template, written when you ask
- [ ] **HQ as an MCP server**, so Hermes Agent and other agents can use HQ's vault tools directly instead of a snapshot
- [ ] **E2EE support for the LiveSync fallback**: decrypt v2 chunks and obfuscated paths with the vault passphrase
- [ ] **Homelab metrics collector** workflow: NAS pool usage, Proxmox node load, uptime probes, git activity into `metrics.csv`
- [ ] **Calendar** in Today's "Coming up" (Google Calendar or CalDAV, read-only)
- [ ] **Conflict notice**: if a note changed in Obsidian between HQ reading and writing it, show a diff instead of retrying silently
- [ ] **Persist agent conversations** as notes, so they survive restarts and are searchable
- [ ] **Workflow editor** in the UI (schedule, days, provider, model) instead of editing frontmatter
- [ ] **Update script** (`deploy/update.sh`) that ships the current commit to the LXC and restarts it
- [ ] **Efficient change detection** for very large vaults over the Local REST API

## Later / ideas

- [ ] Email: draft and send follow-ups through a mail provider (today it's `mailto:`)
- [ ] Attachments and images in the mirror (today only `.md` and `.csv`)
- [ ] Per-provider cost and token usage on the Workflows page
- [ ] Notifications (ntfy / Home Assistant) when a workflow fails or something becomes due
- [ ] Multi-user: identify viewers from Tailscale identity headers on untagged devices
- [ ] Prometheus `/metrics` endpoint for HQ itself (mirror mode, last sync, workflow results)
- [ ] Graph view: filters by folder and tag, local graph for the open note
- [ ] More layout presets (Johnny.Decimal, plain PARA, journal-first vaults)

## Known limitations

- Only one person per HQ; there are no accounts. Access control is the tailnet ACL, plus the optional `HQ_TOKEN`.
- Agent conversations live in memory and reset when the server restarts.
- The LiveSync fallback can't read end-to-end-encrypted databases; use the vault-share fallback instead.
- Claude and Nous Portal have only been tested against mocked APIs; llama.cpp and Hermes Agent have been tested live.
- The graph view shows at most `HQ_GRAPH_MAX_NODES` (500) of the most-linked notes.

## Done

See [CHANGELOG.md](CHANGELOG.md) for details.

- [x] Dashboard: Home feed, Today plan, Needs you, Content, Metrics, Projects, People, Workflows, Graph, Vault
- [x] Command palette, keyboard shortcuts, light/dark themes, phone layout, ambient backdrop
- [x] Agent tool loop over the vault with path confinement, input validation and per-area access rules
- [x] Providers: Claude (Anthropic SDK), Nous Portal, llama.cpp, Hermes Agent; per-workflow provider and model
- [x] Scheduled workflows with run receipts
- [x] Vault mirror: Obsidian Local REST API (live, write-through), then a vault share (optionally writable), then LiveSync CouchDB
- [x] Vault layout profiles: notes found by type, created from the vault's own templates, agent rules from its `AGENTS.md`
- [x] Tailnet-only HTTPS deployment: LXC installer, hardened systemd unit, `tailscale serve`; Docker Compose alternative
- [x] Test suite (37 tests) with CI on Node 20 and 22
