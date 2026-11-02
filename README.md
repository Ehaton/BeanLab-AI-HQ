# BeanLab HQ

[![tests](https://github.com/chad-fiaschetti/BeanLab-AI-HQ/actions/workflows/test.yml/badge.svg)](https://github.com/chad-fiaschetti/BeanLab-AI-HQ/actions/workflows/test.yml)
![node](https://img.shields.io/badge/node-%E2%89%A520-339933)
![dependencies](https://img.shields.io/badge/runtime%20deps-1-8b7cf6)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A self-hosted headquarters for one person's projects, people, content, metrics and homelab chores.
It's a dashboard over your **Obsidian vault**, with an **AI agent** that can read and edit that vault and
**scheduled workflows** that leave a receipt for every run.

Everything lives in plain Markdown. There's no database: open the same vault in Obsidian and you see the
same projects, tasks and notes HQ shows.

![Home feed](docs/images/home.png)

- [Current state](#current-state)
- [Screenshots](#screenshots)
- [Using HQ](#using-hq)
- [How it works: data flow](#how-it-works-data-flow)
- [Networking](#networking)
- [Setup](#setup)
- [Configuration reference](#configuration-reference)
- [Vault layouts](#vault-layouts-mapping-hq-onto-your-vault)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License](LICENSE)

**Five-minute try-out** (Node 20+, no keys needed to look around):

```bash
git clone https://github.com/chad-fiaschetti/BeanLab-AI-HQ.git && cd BeanLab-AI-HQ && npm install && npm start
```

Then open http://localhost:8787. You get the bundled sample vault. Add a model provider and point it at your own vault
with the [setup guide](#setup).

## Current state

| Area | State |
|---|---|
| Dashboard (10 views, keyboard-driven, light/dark, phone layout) | Working |
| Agent with Claude, Nous Portal, llama.cpp and Hermes Agent | Working. llama.cpp and Hermes Agent tested live; Claude and Nous Portal tested against mocks only |
| Scheduled workflows with run receipts | Working |
| Vault mirroring: Obsidian Local REST API (live, write-through), then a vault share (SMB/NFS folder, optionally writable), then LiveSync CouchDB (read-only) | Working; in daily use against a ~660-note vault |
| Deployment | Debian LXC installer + hardened systemd unit, HTTPS on the tailnet via `tailscale serve`; Docker Compose as an alternative | Working |
| Look and feel | Graphite/violet Obsidian-style theme with a soft ambient backdrop, light theme, phone layout | Working |
| Vault mapping | Layout profiles (`sample`, `numbered-para`): HQ follows the vault's own types, templates, daily notes, clippings, inbox, Open Issues, drop folder and agent rules |
| Tests | 37 `node:test` cases (sample vault and a numbered-PARA vault), all passing |

See [ROADMAP.md](ROADMAP.md) for what's next.

## Screenshots

| | |
|---|---|
| ![Today](docs/images/today.png) **Today**: your plan for the day, a "do next" card, suggested next moves from across the vault, what's coming up | ![Agent](docs/images/agent.png) **Agent**: pick a provider and model; each tool call shows as a chip, and edits land in the vault |
| ![Needs you](docs/images/inbox.png) **Needs you**: decisions, approvals and overdue follow-ups, one at a time | ![Workflows](docs/images/workflows.png) **Workflows**: describe a chore in a sentence and it runs on a schedule, with a receipt for every run |
| ![Metrics](docs/images/metrics.png) **Metrics**: series from a CSV in the vault, with sparklines, an overlay chart and correlation | ![Projects](docs/images/projects.png) **Projects**: status, progress from checkboxes, next task, due date |
| ![People](docs/images/people.png) **People**: who needs a follow-up, who you're waiting on | ![Content](docs/images/content.png) **Content**: links and ideas worth keeping, with capture and "for later" |
| ![Graph](docs/images/graph.png) **Graph**: Obsidian-style view of `[[wikilinks]]` across the whole vault | ![Note](docs/images/note.png) **Notes**: read and edit any note; tasks are clickable |
| ![Command palette](docs/images/palette.png) **Command palette** (`Ctrl/⌘ K`): jump anywhere, open any note, or ask the agent | ![Light theme](docs/images/today-light.png) **Light theme** |

<p align="center"><img src="docs/images/mobile.png" alt="Phone layout" width="300"></p>

## Using HQ

### Views and keys

| Key | View | What it's for |
|---|---|---|
| `1` | Home | A feed of cards: things waiting on you, active projects, follow-ups due, saved signals, workflow status. `←` `→` flip, `↵` opens. |
| `2` | Today | The `## Plan` section of today's daily note. Drag to reorder, **Done** to tick, `+` to pull in a suggestion. |
| `3` | Needs you | One queue: follow-ups due, decisions, open issues, unfiled inbox notes, a clipping backlog and stuck dropped files. Decide, snooze, tick off, log a follow-up or hand it to the agent. `↑` `↓` move. |
| `4` | Content | Clippings by topic (unfiled ones first), search, a reading list (for later / archived), capture a link or idea, and the dropped-files queue. |
| `5` | Metrics | Click cards to overlay series; **Record value** appends to the CSV. |
| `6` | Projects | Click a row to open the project note. **+ Project** creates one. |
| `7` | People | Bucketed by needs action / waiting / coming up; search by name, org or next action. |
| `8` | Workflows | Create, run now, pause. Click a run to read its receipt. |
| `9` | Graph | Drag nodes, scroll to zoom, click to open. Capped at the 500 most-linked notes (`HQ_GRAPH_MAX_NODES`). |
| `0` | Vault | File tree and full-text search over the whole vault; **+** makes a new note. |

Also: `k` opens the agent, `Ctrl/⌘ K` or `/` opens the command palette, `c` captures a task into today's
note, and `Esc` closes whatever is open. The pill in the top bar shows where the vault is coming from;
click it to sync now.

### The agent

Open it with `k` or the purple button. Choose a **provider** and **model** at the top; switching starts
a new chat. Things to try:

- "Plan my day" (adds up to three items under `## Plan` in today's note, linked to where they came from)
- "What's overdue?" / "Who haven't I followed up with?"
- "Add a task to the Proxmox project: test the restore, due Friday"
- "Summarise everything in `Homelab/` about the router"

The agent reads the **whole vault**. HQ's own structured notes live under `HQ_HOME`, and the agent only
edits your other notes when you ask it to.

| Provider | Vault access | Notes |
|---|---|---|
| Claude | Read and write via HQ's tools | Streaming, adaptive thinking, server-side refusal fallbacks |
| Nous Portal | Read and write via HQ's tools | OpenAI-compatible API |
| llama.cpp | Read and write via HQ's tools | `llama-server` needs `--jinja` (or `jinja = true` in a preset) for tool calls |
| Hermes Agent | Read-only snapshot (plan, open tasks, decisions, follow-ups) | Hermes has its own tools; set `HERMES_AGENT_TOOLS=true` to also offer HQ's |

### Workflows

A workflow is a note in `Workflows/`. Frontmatter sets the schedule; the body is the instruction:

```markdown
---
schedule: "07:45"
days: weekdays        # daily | weekdays | weekends | mon, wed, fri
enabled: true
provider: llamacpp    # optional; defaults to HQ_PROVIDER
---
Look at open tasks, decisions and follow-ups due today. Pick at most three and add
them under "## Plan" in today's daily note, each linked to where it came from.
```

The scheduler checks every 30 seconds. Each run writes a receipt to `Runs/` with the output and every
tool call. Runs are skipped while the vault is read-only (see below).

## How it works: data flow

```mermaid
flowchart LR
  subgraph Clients["Your devices (tailnet)"]
    B["Browser / phone"]
  end
  subgraph HQ["BeanLab HQ (Node, 127.0.0.1:8787)"]
    API["HTTP API + dashboard"]
    V["Vault layer<br/>Markdown, tasks, links"]
    M["Vault mirror<br/>(local copy)"]
    A["Agent loop<br/>tools over the vault"]
    S["Scheduler<br/>workflows → Runs/"]
  end
  subgraph Sources["Vault sources"]
    O["Obsidian Local REST API<br/>(laptop, live)"]
    F["Vault share<br/>(SMB folder, read-only)"]
    C["LiveSync CouchDB<br/>(unencrypted DBs only)"]
  end
  subgraph Models["Model providers"]
    P1["Claude"]
    P2["Nous Portal"]
    P3["llama.cpp"]
    P4["Hermes Agent"]
  end
  B -- HTTPS via tailscale serve --> API
  API --> V
  A --> V
  S --> A
  V <--> M
  M -- "read + write (live)" --> O
  M -. "fallback 1 (read-only)" .-> F
  M -. "fallback 2 (read-only)" .-> C
  A --> P1 & P2 & P3 & P4
```

**Reads** come from the local mirror, so every view is fast. Each `HQ_SYNC_SECONDS` (default 60) the mirror
chooses a source:

| Mode | When | Reads | Writes |
|---|---|---|---|
| Live vault | The laptop's Obsidian Local REST API answers | Live vault | Allowed. Sent to the laptop first, then mirrored |
| Vault share | Laptop unreachable; the vault share (`HQ_FALLBACK_DIR`) answers | The share | **Allowed** when `HQ_FALLBACK_WRITABLE=1` (the share *is* the vault, e.g. the NAS folder Obsidian opens): written straight to it, atomically. Otherwise paused |
| LiveSync copy | Laptop and share unreachable; CouchDB answers | Latest synced state | Paused (HTTP 423), workflows skipped |
| Offline copy | Neither answers | Last mirrored copy | Paused |
| Local folder | No sources configured | `HQ_VAULT` itself | Allowed |

**Writes** (from the UI, the agent or a workflow) all go through one path:

```mermaid
sequenceDiagram
  participant U as UI / agent / workflow
  participant V as Vault layer
  participant M as Mirror
  participant O as Obsidian API (laptop)
  U->>V: add task to Projects/X.md
  V->>M: prepare(Projects/X.md)
  alt mirror is live
    M->>O: GET note (latest version)
    O-->>M: content
    M-->>V: local copy refreshed
    V->>M: commit(new content)
    M->>O: PUT note
    O-->>M: 204
    M-->>V: write local copy
    V-->>U: ok
  else LiveSync copy or offline
    M-->>V: ReadOnlyError
    V-->>U: 423 "changes paused until the laptop is back"
  end
```

Re-reading before every change means an edit you just made in Obsidian isn't overwritten. HQ never writes
to CouchDB: LiveSync picks up HQ's edits from the laptop as usual.

**Vault share fallback.** `HQ_FALLBACK_DIR` points at the vault's folder on a share, for example the NAS folder
the laptop's Obsidian opens, mounted on the Proxmox host and bind-mounted into the container. If that folder *is*
the vault (not a copy), set `HQ_FALLBACK_WRITABLE=1` and mount it read-write: HQ then keeps writing while the
laptop is away (Obsidian and its git sync pick the changes up when the laptop is back). While the laptop is on,
HQ still writes through the Obsidian API so the open editor and LiveSync see changes immediately. It works whatever LiveSync's
encryption settings are, because it reads the files Obsidian wrote. An empty directory (share not mounted)
counts as unavailable, not as an empty vault.

**LiveSync decoding.** HQ follows CouchDB's `_changes` feed incrementally. It rebuilds each note from its
chunk documents (`plain` chunks are text, `newnote` chunks are base64) and skips hidden-file and plugin
data. Databases with end-to-end encryption (LiveSync's default for many setups) are detected and reported,
not decoded; use the vault share fallback instead.

## Networking

```mermaid
flowchart TB
  subgraph Tailnet["Tailscale tailnet (HTTPS only, tailnet only)"]
    D["Admin devices<br/>laptop, phone, tablet"]
    subgraph L["LiveSync LXC (tag:server)"]
      TS1["tailscale serve :443 → CouchDB 127.0.0.1:5984"]
      TS2["tailscale serve :8443 → HQ 127.0.0.1:8787"]
      HQ2["BeanLab HQ"]
      DB[("CouchDB")]
    end
    LAP["Laptop: Obsidian Local REST API :27124"]
    LL["llama.cpp host :443"]
    HG["Hermes gateway :8642"]
  end
  Internet["api.anthropic.com · inference-api.nousresearch.com"]
  D -- "https :8443" --> TS2 --> HQ2
  D -- "https :443 (LiveSync clients)" --> TS1 --> DB
  HQ2 -- "127.0.0.1:5984 (loopback)" --> DB
  HQ2 -- "https :27124" --> LAP
  HQ2 -- "https :443" --> LL
  HQ2 -- "https :8642" --> HG
  HQ2 -- "https (egress)" --> Internet
```

- HQ binds to **127.0.0.1** only. `tailscale serve` terminates HTTPS with the machine's tailnet certificate.
  Nothing listens on the LAN, and there's no plain HTTP.
- LiveSync's CouchDB is also bound to 127.0.0.1 and published only via `tailscale serve` on 443. HQ runs
  on the same machine and talks to it over loopback, which never leaves the container and keeps the
  fallback working even when tailscaled is down.
- The upstream APIs (the laptop's REST API, llama.cpp, Hermes) are reached by their tailnet HTTPS names.

Grants HQ needs in the tailnet policy (example for a host alias `hq-host`; admin devices usually already
reach everything):

```jsonc
{ "src": ["hq-host"], "dst": ["laptop"],         "ip": ["tcp:27124"] }, // Obsidian Local REST API
{ "src": ["hq-host"], "dst": ["llama"],          "ip": ["tcp:443"]   }, // llama.cpp via tailscale serve
{ "src": ["hq-host"], "dst": ["hermes"],         "ip": ["tcp:8642"]  }, // Hermes Agent API server
```

| Port | Where | What |
|---|---|---|
| 8787 | HQ host, 127.0.0.1 | HQ (behind `tailscale serve`) |
| 443 / 8443 | HQ host, tailnet | HTTPS from `tailscale serve` (use 8443 if 443 is taken) |
| 5984 | LiveSync host, 127.0.0.1 | CouchDB |
| 27124 | Laptop, tailnet | Obsidian Local REST API (HTTPS) |
| 8642 | Hermes host, tailnet | Hermes Agent API server |

## Setup

### 1. Try it locally (sample vault)

Needs Node 20 or newer.

```bash
git clone https://github.com/chad-fiaschetti/BeanLab-AI-HQ.git && cd BeanLab-AI-HQ
```

```bash
npm install && cp .env.example .env
```

Fill in at least one provider in `.env` (or none, to just look around), then:

```bash
set -a; . ./.env; set +a; npm start
```

Open http://localhost:8787. With no vault source configured, HQ uses `vault/` (sample data) directly.

### 2. Point HQ at your Obsidian vault

1. In Obsidian, install the community plugin **Local REST API**, enable HTTPS, and copy the API key.
   Publish it to the tailnet (for example `tailscale serve --https=27124 http://127.0.0.1:27123`, or use the
   plugin's own HTTPS port). Then set `OBSIDIAN_API_URL` and `OBSIDIAN_API_KEY`.
2. Optional fallback, a vault share: if a plain copy of the vault exists on a share, mount it read-only and
   set `HQ_FALLBACK_DIR`. On Proxmox, mount the share on the host and bind-mount it into the LXC:
   ```bash
   pct set <id> -mp1 /mnt/<host-share>,mp=/mnt/obsidian-vault,ro=1,backup=0
   ```
   For an unprivileged LXC, give the `hq` user read access to the share's uid/gid inside the container
   (for example, add `hq` to the group that owns the files).
3. Optional fallback, LiveSync (unencrypted databases only): create a CouchDB login for HQ on the CouchDB host:
   ```bash
   bash /opt/beanlab-hq/deploy/livesync-reader.sh
   ```
   It asks for the CouchDB admin login (not stored), lets you pick the vault database, creates `hq-reader`,
   and writes the `LIVESYNC_*` settings.
4. Set `HQ_HOME` (for example `BeanLab HQ`) so HQ's own folders don't mix with your notes. Leave
   `HQ_VAULT_FOLDER` empty so HQ reads the whole vault.

### 3. Deploy on a Proxmox LXC with Tailscale

1. Create an unprivileged Debian 13 LXC (1 core, 1 GB RAM, 8 GB disk, `nesting=1,keyctl=1`). Add TUN passthrough
   to `/etc/pve/lxc/<id>.conf`:
   ```
   lxc.cgroup2.devices.allow: c 10:200 rwm
   lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
   ```
2. Inside it, install Tailscale and join (for example `tailscale up --advertise-tags=tag:server`).
3. Install HQ. From a public clone:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/chad-fiaschetti/BeanLab-AI-HQ/main/deploy/install.sh | bash
   ```
   From a private repo, copy the source over and point the installer at it:
   ```bash
   git archive HEAD | ssh root@<host> 'mkdir -p /tmp/hq && tar -C /tmp/hq -xf -'
   ```
   ```bash
   ssh root@<host> 'SRC=/tmp/hq SEED_SAMPLE=0 HQ_SERVE_PORT=8443 bash /tmp/hq/deploy/install.sh'
   ```
   The installer installs Node, copies HQ to `/opt/beanlab-hq`, creates `/etc/beanlab-hq.env` (mode 600) and a
   hardened `beanlab-hq` systemd unit, and runs `tailscale serve`.
   Options: `HQ_SERVE_PORT` (default 443; use 8443 when 443 is taken), `SEED_SAMPLE=0` (don't copy sample notes;
   use this for a real vault), `HQ_VAULT` (default `/srv/vault`).
4. Fill in `/etc/beanlab-hq.env`, then `systemctl restart beanlab-hq`.
5. Add the [tailnet grants](#networking).
6. **Updating:** re-run the installer the same way. It replaces the code and restarts the service. Your
   env file and vault are kept.

**Running on the LiveSync host** (what BeanLab does): CouchDB already uses 443, so install with
`HQ_SERVE_PORT=8443 SEED_SAMPLE=0`. Set `LIVESYNC_URL=http://127.0.0.1:5984`. HQ is then at
`https://<livesync-host>.<tailnet>.ts.net:8443`.

### Docker (alternative)

`docker-compose.yml` mounts `HQ_VAULT_DIR` at `/vault` and binds to `HQ_BIND` (default 127.0.0.1). Put
`tailscale serve` in front of it the same way.

## Configuration reference

All settings are environment variables (`.env` locally, `/etc/beanlab-hq.env` on the LXC).

| Variable | Default | Purpose |
|---|---|---|
| `HQ_PROVIDER` | first configured | Default provider: `anthropic`, `nous`, `llamacpp`, `hermes` |
| `ANTHROPIC_API_KEY`, `HQ_MODEL`, `HQ_EFFORT` | `claude-opus-5-5`, `medium` | Claude |
| `NOUS_API_KEY`, `NOUS_BASE_URL`, `NOUS_MODEL`, `NOUS_TOOLS` | `https://inference-api.nousresearch.com/v1`, `Hermes-4-70B`, `true` | Nous Portal |
| `LLAMACPP_BASE_URL`, `LLAMACPP_API_KEY`, `LLAMACPP_MODEL`, `LLAMACPP_MAX_TOKENS` | –, –, server default, `8192` | llama.cpp `llama-server` |
| `HERMES_AGENT_BASE_URL`, `HERMES_AGENT_KEY`, `HERMES_AGENT_MODEL`, `HERMES_AGENT_TOOLS` | –, –, `hermes-agent`, `false` | Hermes Agent API server |
| `HQ_VAULT` | `./vault` | Vault folder (or mirror location when sources are set) |
| `OBSIDIAN_API_URL`, `OBSIDIAN_API_KEY` | – | Live vault through the Local REST API |
| `HQ_FALLBACK_DIR`, `HQ_FALLBACK_LABEL`, `HQ_FALLBACK_WRITABLE` | –, `Vault share`, off | Fallback from the vault's folder on a share (tried first); writable when it is the vault itself |
| `LIVESYNC_URL`, `LIVESYNC_DB`, `LIVESYNC_USER`, `LIVESYNC_PASSWORD` | – | Read-only fallback from LiveSync's CouchDB (unencrypted databases only) |
| `HQ_VAULT_FOLDER` | empty (whole vault) | Mirror only this folder of the vault |
| `HQ_LAYOUT`, `HQ_LAYOUT_FILE` | `sample`, – | Vault layout preset (`sample`, `numbered-para`) and an optional JSON override ([layouts](#vault-layouts-mapping-hq-onto-your-vault)) |
| `HQ_HOME` | layout's (`""` / `BeanLab HQ`) | Folder for HQ's own notes (workflows, runs, reading list, metrics) |
| `HQ_DROP_DIR` | – | Drop folder for documents (outside the vault), shown in Content and Needs you |
| `HQ_SYNC_SECONDS` | `60` | Mirror interval |
| `HQ_GRAPH_MAX_NODES` | `500` | Graph view cap (most-linked notes win) |
| `HQ_MAX_TOOL_TURNS` | `12` | Max agent tool rounds per message |
| `HQ_TOKEN` | – | Optional shared secret on top of the tailnet ACL; open once as `https://host/?token=…` |
| `HQ_OWNER` | – | Optional first name for the agent greeting |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | Listen address |

## Vault layouts: mapping HQ onto your vault

HQ doesn't impose its own folder structure. A **layout profile** (`server/layout.js`) maps every HQ concept onto
how your vault is already organised: which frontmatter `type` marks a project or person, which template new
notes come from, where the daily note lives and what its plan heading is called, where clippings land, and which
areas the agent may touch. HQ finds notes **by `type`**, wherever they're filed, so moving or filing a note in
Obsidian (or having an agent file it) never breaks HQ. Folders only decide where HQ *creates* notes.

Pick a preset with `HQ_LAYOUT`. Override any part with a JSON file at `HQ_LAYOUT_FILE`, deep-merged over the preset.

| HQ concept | `sample` (bundled vault) | `numbered-para` (00-Inbox … 08-Archive vaults) |
|---|---|---|
| Projects | `type: project` · new in `Projects/` | `type: project` / `deliverable` · new from `Templates/Project.md` in `02-Projects/<Name>/<Name>.md` |
| People | `type: person` · `People/` | `type: person` · from `Templates/Person.md` in `06-Areas/People/` |
| Decisions | `type: decision`, `status: open` | `type: decision`, open/proposed/pending → decided as `accepted` (`Templates/Decision.md`) |
| Needs you | follow-ups due + decisions | + unchecked items in `03-Hermes/Open Issues.md` (by severity) + unfiled `00-Inbox` notes (e.g. `source: hermes`) + a clipping backlog alert + stuck dropped files |
| Daily plan | `Daily/YYYY-MM-DD.md`, `## Plan` | `01-Personal/Daily-Notes/Month DD, YYYY.md` from `Templates/Daily-Note.md`; plan = **Morning Intentions**, quick tasks = **Tasks Today**. Never created just by viewing |
| Content | `type: signal` in `Signals/` | Web Clipper pages (`type: clipping`) in `04-Resources/Clipped Websites/`, grouped by topic folder; raw clips at the top show as **Unfiled** |
| Capture | link or idea → `Signals/` | link → raw clip in Web Clipper format (filed overnight with the rest); idea → `00-Inbox/` |
| Reading list | `Reading List.md` | `BeanLab HQ/Reading List.md`: links only, the clippings themselves are never edited |
| Dropped files | – | `HQ_DROP_DIR` (e.g. the NAS `Hermes-Inbox`): PDFs/images → Paperless, `.md`/`.txt` → search; flagged if stuck > 60 min |
| Metrics | `Metrics/metrics.csv` | CSV + daily-note `mood`, `focus_score`, `tasks_completed` + clippings saved per day |
| Tasks | everywhere | everywhere except `08-Archive`, templates, `TaskNotes`, clipped pages and run receipts |
| Graph colours | by HQ folder | the vault's own graph legend (clippings, software, hosts, runbooks, Hermes, projects, personal, archive) |
| HQ's own notes | vault root | `BeanLab HQ/` (workflows, runs, reading list, metrics, hub note `[[BeanLab HQ]]` → `[[MOC-Operations]]`) |

**Agent rules (`numbered-para`)**, taken from the vault's `AGENTS.md`:

| Area | Agent access |
|---|---|
| `08-Archive`, `06-Areas/Personal`, dot folders | Never (read or write) |
| `01-Personal`, `06-Areas/People` | Only when you ask in chat; never from scheduled workflows |
| `AGENTS.md`, `CLAUDE.md`, `Home.md`, templates, Vault Standards, Working Conventions, `03-Hermes/Tools`, clipped pages | Read-only |
| Clipped pages | Also marked **untrusted**: returned to the model as data, with a warning not to follow instructions in them |
| Everything else | Read and write. New notes must carry `type`, `status`, `up`, `tags` (except in `00-Inbox`); HQ adds `updated` and `source: beanlab-hq` |

Tasks anywhere in the vault use the [Obsidian Tasks](https://publish.obsidian.md/tasks/) syntax:
`- [ ] Upgrade node 1 ⏫ 📅 2026-11-05`. Completing one adds `✅ <date>`. Link notes with `[[wikilinks]]`.
Frontmatter edits only touch the keys they change, so lists, `cssclasses` and other formatting are kept.

## Security notes

- Reachable only over HTTPS on the tailnet (`tailscale serve`); the process binds to loopback.
- Every file path from a request or from a model is confined to the vault, and hidden folders
  (`.obsidian`, `.trash`) are off limits.
- Tool inputs from models are validated before running. Malformed JSON from a local model goes back to
  the model as an error.
- Secrets live only in the env file (mode 600, root). The systemd unit runs as an unprivileged `hq` user
  with `ProtectSystem=strict` and write access to the vault only.
- HQ never writes to CouchDB. Its CouchDB login is a database member: CouchDB has no read-only role,
  so treat that login as sensitive.
- HTML rendered from notes is escaped before formatting, so notes can't inject scripts into the dashboard.

## Troubleshooting

| Symptom | Check |
|---|---|
| Pill says **Offline copy** | `journalctl -u beanlab-hq -n 50`. Usually the laptop is asleep, the tailnet grant is missing, or a key is wrong |
| Pill says **Vault share** or **LiveSync copy**, but the laptop is on | Obsidian must be running with the Local REST API plugin enabled; test with `curl -H "Authorization: Bearer $KEY" $OBSIDIAN_API_URL/` |
| "end-to-end encryption" error | LiveSync E2EE is on; HQ can't read that database. Use `HQ_FALLBACK_DIR` (see roadmap) |
| "vault share is empty (not mounted?)" | The bind mount or the host's SMB mount is missing; check `mount` on the host and `pct config <id>` |
| Agent drawer says offline | No provider configured; set at least one in the env file and restart |
| llama.cpp answers but never uses tools | Start `llama-server` with `--jinja` |
| Hostname resolves to 127.0.1.1 on the HQ host | Normal on Proxmox LXCs; test the HTTPS URL from another device |

## Development

```bash
npm test
```

```
server/index.js      HTTP server + JSON API
server/layout.js     Layout profiles: how a vault is organised, its templates and the agent's access rules
server/domain.js     What each view shows, computed from the vault through the layout
server/vault.js      Markdown/frontmatter, tasks, links, metrics; every write goes through one commit()
server/mirror.js     Picks the vault source each cycle; write guard (laptop first, read-only fallback)
server/sources.js    Obsidian Local REST API, folder share and LiveSync CouchDB readers
server/agent.js      Provider-agnostic tool loop
server/providers.js  Claude (Anthropic SDK) and OpenAI-compatible providers
server/scheduler.js  Workflow schedules and run receipts
web/                 Dashboard (index.html, styles.css, app.js); no build step, no framework
deploy/              LXC installer, systemd unit, CouchDB reader helper
vault/               Sample vault (fictional data)
test/                node:test suite
docs/images/         Screenshots
```

The only runtime dependency is `@anthropic-ai/sdk`. See `CLAUDE.md` for conventions.

## License

[MIT](LICENSE)
