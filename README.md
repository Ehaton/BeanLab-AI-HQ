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

## The agent

The agent is Claude (`claude-opus-5-5` by default) running a tool loop in `server/agent.js`.
Its tools: search, list, read, write, append and update-fields on notes; list, add and
complete tasks; record a metric. All paths are confined to the vault. Hidden folders such
as `.obsidian/` are off limits.

- Replies stream into the drawer, with a chip for each tool call.
- Conversations are kept in memory per browser tab and reset with **New chat**.
- Server-side fallbacks are on (`fallbacks: "default"`), so a request that the model's
  safety classifiers decline is retried on Anthropic's recommended fallback model instead
  of failing. Remove the `betas`/`fallbacks` lines in `agent.js` to turn that off.
- Without `ANTHROPIC_API_KEY` everything except the agent and workflows still works.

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

## Run it

Needs Node 20 or newer.

```bash
npm install
```

```bash
cp .env.example .env   # then add ANTHROPIC_API_KEY, and HQ_TOKEN if it's reachable by others
```

```bash
set -a; . ./.env; set +a; npm start
```

Open http://localhost:8787. To use your real vault, set `HQ_VAULT=/path/to/your/vault`.

### Docker / homelab

```bash
docker compose up -d --build
```

`docker-compose.yml` mounts `HQ_VAULT_DIR` at `/vault` and binds to `HQ_BIND` (default
`127.0.0.1`). On the homelab, set `HQ_BIND` to the host's tailnet IP so the dashboard is only reachable over
Tailscale. Also set `HQ_TOKEN`, then open `http://<host>:8787/?token=<HQ_TOKEN>` once; the browser remembers it.
The container runs as uid 1000, so the vault directory must be writable by that user.

To edit from Obsidian on other machines, sync the vault folder with Syncthing, Obsidian Sync,
or a git repo (for example on Gitea). The dashboard reads files fresh on every request, so
synced edits show up on the next refresh.

## Tests

```bash
npm test
```

Covers frontmatter parsing, Tasks syntax, path confinement, task edits, the link graph,
schedules, tool input validation and the agent loop (with a fake client).

## Layout

```
server/index.js      HTTP server + JSON API (only dependency: @anthropic-ai/sdk)
server/vault.js      Markdown/frontmatter vault access, tasks, links, metrics
server/agent.js      Claude tool loop
server/scheduler.js  Workflow schedules and run receipts
web/                 Dashboard: index.html, styles.css, app.js (no build step)
vault/               Sample Obsidian vault
test/                node:test suite
```

## Ideas for next steps

- A metrics collector workflow that pulls numbers from homelab services (TrueNAS pool usage,
  Uptime Kuma, Gitea activity) into `Metrics/metrics.csv`.
- Calendar import into Today's "Coming up".
- Email drafting through a mail provider instead of `mailto:`.
