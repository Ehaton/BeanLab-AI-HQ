# Roadmap

Status as of 2026-11-02. Tick items off as they land; keep "Now" short.

## Now: finish the BeanLab deployment (LXC 102, LiveSync host)

HQ is installed on LXC 102 as `beanlab-hq` (systemd), served at `https://<livesync-host>.<tailnet>.ts.net:8443`,
reading the whole vault (`HQ_VAULT_FOLDER` empty) with HQ's own notes under `HQ_HOME="BeanLab HQ"`.

- [ ] Paste the tailnet policy change (beanlab-ops, branch `claude/amazing-faraday-wmsu6v`) into the Tailscale admin console:
      LXC 102 → laptop `:27124`, llama `:443`, hermes-gateway `:8642`
- [ ] Add `OBSIDIAN_API_KEY` to `/etc/beanlab-hq.env`
- [ ] Run `deploy/livesync-reader.sh` on 102 (creates `hq-reader`, fills `LIVESYNC_*`)
- [ ] Confirm whether LiveSync end-to-end encryption is on (if so, see "E2EE support" below)
- [ ] Add `LLAMACPP_API_KEY` and `HERMES_AGENT_KEY` (and `ANTHROPIC_API_KEY` / `NOUS_API_KEY` if wanted)
- [ ] `systemctl restart beanlab-hq`; check that the pill says **Live vault** and the agent answers with llama.cpp
- [ ] First live test of Claude and Nous Portal (only tested against mocks so far); confirm Nous model IDs from `/v1/models`
- [ ] Decide on `HQ_TOKEN` (optional extra secret on top of the tailnet ACL)

## Next

- [ ] **E2EE support for the LiveSync fallback**: decrypt chunks with the vault passphrase (`LIVESYNC_PASSPHRASE`)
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
- [x] Vault mirror: Obsidian Local REST API (live, write-through) with LiveSync CouchDB fallback (read-only)
- [x] Whole-vault reading, with HQ's own folders under `HQ_HOME`
- [x] Tailnet-only HTTPS deployment: LXC installer, hardened systemd unit, `tailscale serve`
- [x] Test suite (22 tests)
