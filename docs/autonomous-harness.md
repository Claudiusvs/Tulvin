# The autonomous harness

The autonomous harness is the half of Tulvin that runs while you are away. It
is a small, long-running Bun process built on [`packages/harness`](../packages/harness):
a scheduler, a findings pipeline and a set of starter stations. It works without
Connectome, and works better beside it.

Interactive sessions (Claude Code, the Claude apps) and the harness never talk
directly. They share folders: the interactive side drops requests into an
**inbox**, and the harness writes **findings**, a **daily brief** and a **weekly
report**. Either side can restart without losing work.

```
interactive session ──handoff-to-background──► inbox/ ──inbox-poll──► your command
        ▲                                                                   │
        └────────background-report──── findings/ · briefs/ · reports/ ◄─────┘
```

## Starter stations

| Station | Cadence (default) | What it does |
|---|---|---|
| `findings-flush` | every 5 min | Promotes valid staged findings to `findings/`, quarantines invalid ones with a reason file |
| `memory-health` | every 15 min | Probes Connectome; a WARNING finding when it is down, a RESOLVED finding when it comes back |
| `inbox-poll` | every 10 min | Runs queued handoff requests through `HARNESS_INBOX_COMMAND`; every outcome becomes a finding |
| `daily-brief` | daily 06:30 | Writes `briefs/brief-YYYY-MM-DD.md`: what needs attention, background work finished, other findings |
| `weekly-report` | Sunday 08:00 | Writes `reports/weekly-YYYY-MM-DD.md`: git activity, findings, inbox, scheduled-task health |

With `TULVIN_LOOPS_DIR` set, the harness also runs the six
[self-improvement jobs](self-improvement.md).

Stations are plain functions in [`packages/harness/examples/`](../packages/harness/examples).
Copy one to write your own, and register it in `serve.ts` or your own runner.

## Run it on your own machine

```sh
export HARNESS_DATA_DIR=~/.tulvin/harness
export HARNESS_INBOX_COMMAND="claude -p"      # optional: what runs each inbox request
bun packages/harness/serve.ts
```

It runs until stopped (Ctrl-C or SIGTERM). Daily and weekly tasks that were
missed while it was down catch up on the next start (daily by default; weekly
only on its next window). To keep it running, use launchd, a systemd user unit
or the container below.

Set the same `HARNESS_DATA_DIR` (or `HARNESS_INBOX_DIR`) in the environment of
your interactive sessions so the `handoff-to-background` and `background-report`
skills find the folders.

## Configuration

Everything is an environment variable. `HARNESS_ENV_FILE` names a `KEY=VALUE`
file to load first; variables already set win.

| Variable | Default | Effect |
|---|---|---|
| `HARNESS_DATA_DIR` | `./data/harness` | Base folder; the folders below default to sub-folders of it |
| `HARNESS_STAGING_DIR` | `findings-staging/` | New findings before validation |
| `HARNESS_FINDINGS_DIR` | `findings/` | Promoted findings |
| `HARNESS_QUARANTINE_DIR` | `findings-quarantine/` | Rejected findings, each with a `.reason.txt` |
| `HARNESS_INBOX_DIR` | `inbox/` | Handoff requests |
| `HARNESS_BRIEFS_DIR` | `briefs/` | Daily briefs |
| `HARNESS_REPORTS_DIR` | `reports/` | Weekly reports |
| `HARNESS_STATE_FILE` | `state/task-runs.json` | Last successful run of each task |
| `HARNESS_STATIONS` | all five | Comma list of stations to run |
| `HARNESS_FLUSH_EVERY_MIN` | `5` | findings-flush cadence |
| `HARNESS_HEALTH_EVERY_MIN` | `15` | memory-health cadence |
| `HARNESS_INBOX_EVERY_MIN` | `10` | inbox-poll cadence |
| `HARNESS_INBOX_COMMAND` | *(unset)* | Command run for each request, split on spaces, no shell. The request is on stdin; stdout becomes the result. Unset: inbox-poll does not start, and says so at boot |
| `HARNESS_INBOX_TIMEOUT_MIN` | `30` | Per-request time limit |
| `HARNESS_BRIEF_TIME` | `06:30` | Daily brief time, `HH:MM` local |
| `HARNESS_REPORT_DAY` | `0` | Weekly report day, 0 = Sunday |
| `HARNESS_REPORT_TIME` | `08:00` | Weekly report time |
| `HARNESS_REPORT_REPOS` | *(none)* | Comma-separated repository paths for the weekly report |
| `CONNECTOME_MCP_URL` | `http://localhost:8766` | What memory-health probes |
| `HARNESS_MEMORY_HEALTH_PATH` | `/mcp` | Path probed; any answer below 500 (401 included) counts as up |
| `TZ` | system | Time zone for daily and weekly schedules |

Invalid values stop the process at start with a message naming the variable.

## The handoff inbox

One request is one Markdown file in the inbox, with flat frontmatter. The full
contract, with the file format and allowed status changes, is at the top of
[`packages/harness/inbox.ts`](../packages/harness/inbox.ts).

| Status | Meaning |
|---|---|
| `queued` | Waiting; written by the interactive side |
| `in_progress` | Claimed by inbox-poll (with a `.lock` file beside it) |
| `done` | Finished; `result` names the finding that holds the output |
| `failed` | Error, timeout, missed `deadline` or no handler; `error` says why. Set back to `queued` to retry |
| `cancelled` | Withdrawn before it started |

Nothing fails quietly: each `done`, `failed` or expired request produces a
finding (`RESOLVED`, `ERROR` or `WARNING`) carrying its `request_id`, and the
next daily brief lists it. A request left `in_progress` by a crash is requeued
after two hours, and failed after two attempts.

The skills [`handoff-to-background`](../packs/autonomous/skills/handoff-to-background/SKILL.md)
and [`background-report`](../packs/autonomous/skills/background-report/SKILL.md) work the inbox
from a conversation. By hand:

```sh
bun packages/harness/inbox-cli.ts add --title "Survey open issues" < request.md
bun packages/harness/inbox-cli.ts list --unread
bun packages/harness/inbox-cli.ts show <request_id>
bun packages/harness/inbox-cli.ts ack <request_id>
```

### What the inbox command may do

`HARNESS_INBOX_COMMAND` runs unattended with the permissions of the harness
process. Give it only what background work needs: reading, fetching public
pages, analysing, writing text to stdout. Restrict a headless Claude Code
session's tools accordingly, keep credentials it does not need out of its
environment, and never let it send messages, spend money or accept terms on
anyone's behalf: those stay with a person in an interactive session.

## Run it on a server beside Connectome

The repository's `docker-compose.yml` has a `harness` service behind the
`autonomous` profile. It uses the same image as Connectome, keeps its folders in
a `harness` volume, and probes Connectome over the compose network.

```sh
docker compose --profile autonomous up -d
docker compose logs -f harness
```

Settings go in an optional `harness.env` next to the compose file (it is
git-ignored):

```sh
# harness.env
HARNESS_BRIEF_TIME=06:30
HARNESS_REPORT_REPOS=/repos/my-project
HARNESS_INBOX_COMMAND=claude -p
```

and the time zone in `.env` or the shell: `TZ=America/New_York docker compose --profile autonomous up -d`.

The stock image holds only Bun and Tulvin. For a weekly report over git
repositories, or an inbox command such as Claude Code, extend it:

```dockerfile
# Dockerfile.harness
FROM tulvin-connectome
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && bun add -g @anthropic-ai/claude-code   # only if HARNESS_INBOX_COMMAND uses it
```

and point the service at it, mounting what it should read:

```yaml
  harness:
    build:
      context: .
      dockerfile: Dockerfile.harness
    volumes:
      - harness:/harness
      - /srv/repos/my-project:/repos/my-project:ro
```

(`tulvin-connectome` stands for whatever your Connectome image is called;
`docker compose images` shows it. A headless Claude Code needs its own
credentials in `harness.env`.)

### Getting requests to the server

The inbox has to be a folder both sides can reach. Choose one:

- **Interactive sessions on the same server** (for example Claude Code over
  SSH): bind-mount a host folder instead of the named volume,
  `- /srv/tulvin/harness:/harness`, and set `HARNESS_DATA_DIR=/srv/tulvin/harness`
  in those sessions.
- **Sessions on a laptop**: sync the bind-mounted folder with a file-sync tool
  (Syncthing, rsync on a timer) to the same path on the laptop. The contract
  tolerates this: writes are atomic renames, and only the harness claims requests.

Keep the server private: reach it over SSH or a private network such as a VPN or
tailnet, not the open internet. Examples in this guide use placeholder paths;
put your own in.

### Without Docker

A systemd unit on the server works the same way:

```ini
# /etc/systemd/system/tulvin-harness.service
[Unit]
Description=Tulvin autonomous harness
After=network-online.target

[Service]
User=tulvin
WorkingDirectory=/opt/tulvin
Environment=HARNESS_DATA_DIR=/srv/tulvin/harness
Environment=HARNESS_ENV_FILE=/etc/tulvin/harness.env
ExecStart=/usr/local/bin/bun packages/harness/serve.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`systemctl enable --now tulvin-harness`, then `journalctl -u tulvin-harness -f`.
