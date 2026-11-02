# Roadmap

Status as of 2026-11-02. Tick items off as they land; keep "Now" short.

## Now: finish the BeanLab deployment (LXC 102, LiveSync host)

HQ is installed on LXC 102 as `beanlab-hq` (systemd), served at `https://<livesync-host>.<tailnet>.ts.net:8443`,
reading the whole vault (`HQ_VAULT_FOLDER` empty) with HQ's own notes under `HQ_HOME="BeanLab HQ"`.

- [x] Paste the tailnet policy change (beanlab-ops, branch `claude/amazing-faraday-wmsu6v`) into the Tailscale admin console:
      LXC 102 → laptop `:27124`, llama `:443`, hermes-gateway `:8642`
- [x] Add `OBSIDIAN_API_KEY`, `LLAMACPP_API_KEY`, `HERMES_AGENT_KEY` (`HERMES_AGENT_MODEL=muninn_research`) to `/etc/beanlab-hq.env`
- [x] Check LiveSync: **end-to-end encryption is on** (v2, path obfuscation) and its connection settings are encrypted, so the CouchDB fallback can't be used as-is
- [x] Bind-mount the vault share into 102 read-only (`pct set 102 -mp1 /mnt/hermes-obsidian-vault,mp=/mnt/obsidian-vault,ro=1,backup=0`), give `hq` read access, and set `HQ_FALLBACK_DIR`
- [ ] Rotate the Nous, Hermes and Obsidian API keys that were pasted into a chat session
- [ ] Add `ANTHROPIC_API_KEY` / `NOUS_API_KEY` if wanted
- [x] Verified 2026-11-02: HQ is **Live vault** (662 notes from the laptop); the share fallback reads the same 662; llama.cpp and Hermes Agent answer through HQ over HTTPS
- [ ] First live test of Claude and Nous Portal (only tested against mocks so far); confirm Nous model IDs from `/v1/models`
- [ ] Paste the cleaned-up tailnet policy (beanlab-ops `bff2ead`: dead hosts pruned, new aliases)
- [x] Map HQ onto the real vault: `HQ_LAYOUT=numbered-para` (types, templates, daily notes, clippings, inbox, Open Issues, `Hermes-Inbox` drops, agent rules)
- [x] Delete the three empty `BeanLab HQ/Daily/2026-11-0{1,2,3}.md` stubs the first version created
- [x] Fix Hermes clip filing: `organize` crashed on empty replies from the reasoning filing model; now 16k-token budget, empty/failed batches skipped, new topic folders when ≥3 clips agree, stale clips → `Unsorted/` after 14 days. Backlog 84 → 7
- [x] HQ writes to the vault share (the NAS folder the laptop opens) while the laptop is away (`HQ_FALLBACK_WRITABLE=1`)
- [ ] Restart LXC 102 once to apply the read-write share mount (pending in Proxmox; restarts CouchDB/LiveSync for a few seconds)
- [ ] Decide on `HQ_TOKEN` (optional extra secret on top of the tailnet ACL)

## Next

- [ ] **Move/file notes from HQ** (inbox → home folder per Vault Standards) through the Obsidian API's move, keeping links intact
- [ ] **Full-page capture**: fetch and convert a link's article text like Web Clipper (today HQ saves the link; Web Clipper or Hermes `ingest` add the text)
- [ ] **TaskNotes support**: show TaskNotes task notes (status/priority/due frontmatter) alongside checkbox tasks
- [ ] **Weekly review** from `Templates/Weekly-Review.md` as a workflow that writes to `01-Personal/Weekly-Reviews` when asked

- [ ] **E2EE support for the LiveSync fallback**: decrypt v2 chunks and obfuscated paths with the vault passphrase (`LIVESYNC_PASSPHRASE`); only needed if the vault share isn't available
- [ ] **HQ as an MCP server** so Hermes Agent (and other agents) can use HQ's vault tools directly instead of a snapshot
- [ ] **Homelab metrics collector** workflow: TrueNAS pool usage, Proxmox node load, Uptime/blackbox status, Gitea activity into `Metrics/metrics.csv`
- [ ] **Calendar** in Today's "Coming up" (Google Calendar or CalDAV, read-only)
- [ ] **Efficient change detection** for big vaults over the Local REST API (avoid per-file reads when the plugin's search doesn't return `stat.mtime`)
- [ ] **Conflict notice**: if a note changed on the laptop between HQ reading and writing it, show a diff instead of retrying silently
- [ ] **Persist agent conversations** as notes (for example `Chats/`), so they survive restarts and are searchable
- [ ] **Workflow editor** in the UI (schedule, days, provider, model) instead of editing frontmatter
- [ ] **Update script** (`deploy/update.sh`) that ships the current commit to the LXC and restarts it

## Later / ideas

- [ ] Email: draft and send follow-ups through a mail provider (today it's `mailto:`)
- [ ] Attachments and images in the mirror (today only `.md` and `.csv`)
- [ ] Per-provider cost and token usage on the Workflows page
- [ ] Notifications (ntfy / Home Assistant) when a workflow fails or something becomes due
- [ ] Multi-user: identify viewers from Tailscale identity headers on untagged devices
- [ ] Prometheus `/metrics` endpoint for HQ itself (mirror mode, last sync, workflow results)
- [ ] Graph view: filters by folder and tag, local graph for the open note

## Done

- [x] Dashboard: Home feed, Today plan, Needs you, Content, Metrics, Projects, People, Workflows, Graph, Vault
- [x] Command palette, keyboard shortcuts, light/dark themes, phone layout
- [x] Agent tool loop over the vault with path confinement and input validation
- [x] Providers: Claude (Anthropic SDK), Nous Portal, llama.cpp, Hermes Agent (OpenAI-compatible); per-workflow provider
- [x] Scheduled workflows with run receipts
- [x] Vault mirror: Obsidian Local REST API (live, write-through) with read-only fallbacks: vault share folder, then LiveSync CouchDB
- [x] Whole-vault reading, with HQ's own folders under `HQ_HOME`
- [x] Tailnet-only HTTPS deployment: LXC installer, hardened systemd unit, `tailscale serve`
- [x] Vault layout profiles: notes found by type, created from the vault's templates, agent rules from AGENTS.md
- [x] Test suite (37 tests)
