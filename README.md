# BeanLab HQ

A local-first headquarters for BeanLab: one dashboard over an **Obsidian vault**, with a
**Claude agent** that can read and edit the vault and **scheduled workflows** that leave a
receipt for every run.

Everything lives in plain Markdown. Open `vault/` in Obsidian and you see the same
projects, people, decisions and tasks the dashboard shows. There's no database to keep in sync.

## What's in it

| View | Key | What it does |
|---|---|---|
| Home | `1` | A feed of cards: things waiting on you, active projects, follow-ups due, saved signals, workflow status. `←` `→` to flip, `↵` to open. |
| Today | `2` | Your plan for the day (the `## Plan` section of today's daily note), a "do next" card, suggestions ranked by due date and priority, what's coming up, and recent runs. Drag to reorder. |
| Needs you | `3` | Open decisions, approvals and overdue follow-ups. Resolve, snooze, log a follow-up, or hand it to the agent. `↑` `↓` to move. |
| Content | `4` | Signals worth keeping (links, ideas, references), with capture, "for later" and archive. |
| Metrics | `5` | Series from `Metrics/metrics.csv`, sparklines, an overlay chart and a correlation readout. |
| Projects | `6` | Every note in `Projects/` with status, progress (from checkboxes), next task and due date. |
| People | `7` | Everyone in `People/`, bucketed by needs action / waiting / coming up. |
| Workflows | `8` | Scheduled automations. Describe a chore in a sentence and it becomes a workflow note. |
| Graph | `9` | Obsidian-style force graph of `[[wikilinks]]` between notes. |
| Vault | `0` | File tree and full-text search; click any note to read or edit it. |

Also: `k` opens the agent, `Ctrl/⌘ K` or `/` opens the command palette, `c` captures a task.

## The vault

```
vault/
  Projects/   one note per project   (frontmatter: status, area, due, progress)
  People/     one note per person    (org, role, email, next_action, follow_up, state)
  Decisions/  things waiting on you  (status open|resolved|snoozed, kind, due)
  Signals/    saved content and ideas (source, url, score, state new|later|archived)
  Workflows/  automations            (schedule "HH:MM", days weekdays|daily|mon,fri, enabled)
  Runs/       receipts written after every workflow run
  Daily/      YYYY-MM-DD notes with ## Plan, ## Log, ## Tasks
  Metrics/metrics.csv   date,metric,value
```

Tasks use the [Obsidian Tasks](https://publish.obsidian.md/tasks/) syntax, so they work with that
plugin too: `- [ ] Upgrade node 1 ⏫ 📅 2026-11-05`. Completing a task adds `✅ <date>`.

The notes that ship in `vault/` are sample data so the dashboard has something to show. Replace them.

## The agent and model providers

The agent runs a tool loop (`server/agent.js`) against whichever provider you pick in the drawer.
Configure any subset in `.env`; only the configured ones show up.

| Provider | Set | How it talks | Vault access |
|---|---|---|---|
| **Claude** | `ANTHROPIC_API_KEY` (`HQ_MODEL`, default `claude-opus-5-5`) | Anthropic SDK, streaming, adaptive thinking, server-side refusal fallbacks | HQ's tools (read and write) |
| **Nous Portal** | `NOUS_API_KEY` (`NOUS_MODEL`, default `Hermes-4-70B`) | OpenAI-compatible Chat Completions | HQ's tools |
| **llama.cpp** | `LLAMACPP_BASE_URL`, `LLAMACPP_API_KEY`, `LLAMACPP_MODEL` | OpenAI-compatible; `llama-server` needs `--jinja` (or `jinja = true` in a preset) for tool calls | HQ's tools |
| **Hermes Agent** | `HERMES_AGENT_BASE_URL`, `HERMES_AGENT_KEY` | Hermes Agent's API server (`API_SERVER_ENABLED=true`, port 8642) | A read-only snapshot of today's plan, open tasks, decisions and follow-ups. Hermes keeps its own tools. Set `HERMES_AGENT_TOOLS=true` to offer HQ's tools as well. |

- `HQ_PROVIDER` picks the default. A workflow can pin one with `provider:` and `model:` in its frontmatter.
- The model list in the drawer comes from each server's `/v1/models`, so llama.cpp router aliases appear automatically.
- Switching provider starts a new chat, because each provider keeps its history in its own format.
- Every tool call is validated before it runs. All paths are confined to the vault, and hidden folders such as `.obsidian/` are off limits. Malformed tool JSON from a local model goes back to the model as a tool error.
- With no provider configured, everything except the agent and workflows still works.

## Where the vault comes from

By default `HQ_VAULT` is just a folder. To work on your real Obsidian vault instead, configure one or both
sources. HQ then keeps a local mirror in `HQ_VAULT` and picks a source every `HQ_SYNC_SECONDS` (default 60):

| Mode | When | Reads | Writes |
|---|---|---|---|
| **Live vault** | The laptop's [Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) answers (`OBSIDIAN_API_URL`, `OBSIDIAN_API_KEY`) | The live vault | Sent to the laptop first, then mirrored. Before each change HQ re-reads the note, so edits made in Obsidian aren't overwritten. |
| **LiveSync copy** | The laptop is unreachable, but CouchDB answers (`LIVESYNC_URL`, `LIVESYNC_DB`, `LIVESYNC_USER`, `LIVESYNC_PASSWORD`) | The latest synced state, including edits made on your phone | Paused: HQ is read-only and scheduled workflows are skipped. HQ never writes to CouchDB. |
| **Offline copy** | Neither answers | The last mirrored copy | Paused |

- A pill in the top bar shows the current mode; click it to sync now.
- Only `.md` and `.csv` files are mirrored.
- `HQ_VAULT_FOLDER` limits HQ to one folder of the vault (for example `BeanLab HQ`), so its `Projects/`, `Daily/` and other folders don't mix with your own notes.
- LiveSync databases with end-to-end encryption can't be read. HQ reports that instead of showing garbage.
- `deploy/livesync-reader.sh` creates a dedicated `hq-reader` CouchDB login and writes the `LIVESYNC_*` settings for you.

## Workflows

A workflow is a note in `Workflows/`:

```markdown
---
schedule: "07:45"
days: weekdays
enabled: true
---
Look at open tasks, decisions and follow-ups due today. Pick at most three and add
them under "## Plan" in today's daily note, each linked to where it came from.
```

The scheduler checks every 30 seconds while the server runs. When a workflow fires, the agent
runs the note body as its instruction. Each run writes a receipt to `Runs/` with the output and
every tool call. Use **Run now** on the Workflows view to test one.

## Run it locally

Needs Node 20 or newer.

```bash
npm install
```

```bash
cp .env.example .env   # fill in at least one provider
```

```bash
set -a; . ./.env; set +a; npm start
```

Open http://localhost:8787. To use a different vault, set `HQ_VAULT=/path/to/vault`.

## Host it on the tailnet (HTTPS only)

HQ binds to `127.0.0.1:8787` by default. `tailscale serve` provides HTTPS with a tailnet certificate,
so it is reachable only as `https://<host>.<tailnet>.ts.net` from devices the tailnet policy allows,
and never on the LAN. The target is a small Debian 13 LXC, following the same pattern as the other services:

1. On a Proxmox node, create an unprivileged Debian 13 LXC (1 core, 1 GB RAM, 8 GB disk, `nesting=1,keyctl=1`).
   Add TUN passthrough to `/etc/pve/lxc/<id>.conf`:
   ```
   lxc.cgroup2.devices.allow: c 10:200 rwm
   lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
   ```
2. Inside the container, install Tailscale and join as `tag:server`. Then run the installer:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/chad-fiaschetti/BeanLab-AI-HQ/main/deploy/install.sh -o install.sh && bash install.sh
   ```
   It installs Node, clones the repo to `/opt/beanlab-hq`, creates `/etc/beanlab-hq.env` (mode 600),
   installs the hardened `beanlab-hq` systemd unit, and runs `tailscale serve --https=443`.
3. Fill in `/etc/beanlab-hq.env`, then `systemctl restart beanlab-hq`.
4. Tailnet policy: admin devices already reach `tag:server` on 443. If HQ calls other tailnet services
   (llama.cpp, Hermes), grant HQ → those hosts on `tcp:443` (and `tcp:8642` for Hermes).

**Running on the LiveSync LXC (102 on kidneybean).** CouchDB already holds 443 there, so install with
`HQ_SERVE_PORT=8443 SEED_SAMPLE=0 bash install.sh`. HQ is then at `https://obsidian-livesync.<tailnet>.ts.net:8443`.
It reads LiveSync over `127.0.0.1:5984`. The tailnet policy needs a grant from `obsidian-livesync` to
`bean-laptop:27124`.

`docker-compose.yml` is still there if you'd rather run it in Docker. Set `HQ_BIND` to `127.0.0.1` and put
`tailscale serve` in front of it the same way.

## Tests

```bash
npm test
```

Covers frontmatter parsing, Tasks syntax, path confinement, task edits, the link graph,
schedules, tool input validation, and the agent loop for every provider type (with fake clients).

## Layout

```
server/index.js      HTTP server + JSON API (only dependency: @anthropic-ai/sdk)
server/vault.js      Markdown/frontmatter vault access, tasks, links, metrics
server/agent.js      Provider-agnostic tool loop
server/providers.js  Claude (SDK) and OpenAI-compatible providers: Nous, llama.cpp, Hermes Agent
server/scheduler.js  Workflow schedules and run receipts
web/                 Dashboard: index.html, styles.css, app.js (no build step)
deploy/              LXC installer and systemd unit
vault/               Sample Obsidian vault
test/                node:test suite
```

## Ideas for next steps

- A metrics collector workflow that pulls numbers from homelab services (TrueNAS pool usage,
  Uptime Kuma, Gitea activity) into `Metrics/metrics.csv`.
- Calendar import into Today's "Coming up".
- Email drafting through a mail provider instead of `mailto:`.
