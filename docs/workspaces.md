# Workspaces and themes

A **workspace** is one self-contained area of your life or work, such as research,
writing or a side business. Each workspace has:

- its own **vault**: a folder of plain markdown, readable in Obsidian;
- its own **Round Table**: the named seats you work with (see the `round-table` skill);
- its own **harness settings**: the interactive desk you talk to, and optional scheduled
  (autonomous) work while you are away;
- a **theme**: what things are called, how the seats sound, and whether they use emoji;
- a **memory namespace** and a list of **packs**.

What every workspace shares:

- **Connectome**, the memory engine. There is one database. Each workspace tags what it
  writes with its namespace, so recall can search one workspace first and the rest
  second.
- **Soma**, your identity files. You are the same person in every workspace.

Workspaces are optional. Without one, Tulvin uses the generic roles, one vault (set by
`CONNECTOME_VAULT_PATH`) and no namespace.

## Create one

Ask Claude Code to "create a workspace". The `workspace` skill interviews you (purpose,
vault, theme, Round Table, night work, memory, packs), shows every file it will write,
and writes only after you agree. Everything goes into your own folders:

| What | Default path |
|---|---|
| Manifest | `~/.tulvin/workspaces/<id>/workspace.yaml` |
| Roster | `~/.tulvin/workspaces/<id>/round-table/roster.yaml` |
| Custom theme | `~/.tulvin/workspaces/<id>/theme.yaml` |
| Vault | Your choice, e.g. `~/Tulvin/<id>/vault` |

To do it by hand, copy `templates/workspace/workspace.example.yaml` to the manifest path,
edit it, and copy `templates/workspace/vault/` to your vault path.

## The manifest

```yaml
schema: 1
id: studio                      # lowercase, digits, hyphens
name: "Studio"
description: "Writing, reading and side projects."
vault:
  path: ~/Tulvin/studio/vault   # ~ and paths relative to this file work
  layout: para-zettelkasten     # or custom, for a folder you already have
theme: neutral                  # a preset name, or a path to your own theme file
roster: ./round-table/roster.yaml
memory:
  namespace: studio             # default: the id
  recall_across_workspaces: true
harness:
  interactive:
    enabled: true
    orchestrator_seat: host     # a seat id from the roster
  autonomous:
    enabled: false
    timezone: UTC               # an IANA time zone, e.g. Europe/Berlin
    quiet_hours: "22:00-07:00"
    stations: []
packs: [core]
```

| Field | Required | Default | Notes |
|---|---|---|---|
| `schema` | yes | | Always `1` for now. |
| `id` | yes | | Folder names and the default namespace. |
| `name` | yes | | Shown to you. |
| `vault.path` | yes | | Must not be inside the Tulvin repository. |
| `vault.layout` | no | `para-zettelkasten` | `custom` leaves your folder layout alone. |
| `theme` | no | `neutral` | Preset name or file path. |
| `roster` | no | none | Must not be inside the Tulvin repository. |
| `memory.namespace` | no | the id | Set on every memory this workspace writes. |
| `memory.recall_across_workspaces` | no | `true` | Fall back to other workspaces when this one has no answer. |
| `harness.interactive.enabled` | no | `true` | |
| `harness.interactive.orchestrator_seat` | no | generic orchestrator | |
| `harness.autonomous.enabled` | no | `false` | Night work is off until you turn it on. |
| `harness.autonomous.timezone` | no | `UTC` | |
| `harness.autonomous.quiet_hours` | no | none | `HH:MM-HH:MM`. |
| `harness.autonomous.stations` | no | `[]` | Station names the scheduler may run. |
| `packs` | no | `[core]` | `core` is always on and always first. |

Unknown keys are errors, so a typo does not pass silently.

Check a manifest:

```bash
bun packages/soma/workspace-manifest.ts ~/.tulvin/workspaces/studio/workspace.yaml
```

It prints the resolved manifest (absolute paths, defaults filled in) or the errors, and
warns about folders that do not exist yet. From code:

```ts
import { loadWorkspaceManifest, workspaceMemoryScope } from './packages/soma/workspace-manifest';

const r = loadWorkspaceManifest('~/.tulvin/workspaces/studio/workspace.yaml');
if (!r.ok) throw new Error(r.errors.join('\n'));
const { manifest, theme } = r.value!;
const scope = workspaceMemoryScope(manifest); // { namespace: 'studio', tags: ['workspace:studio'] }
```

## The vault

`templates/workspace/vault/` is a skeleton with a README in every folder. It has three
layers:

| Layer | Folders | Who writes |
|---|---|---|
| Action (PARA) | `0-inbox/`, `1-projects/`, `2-areas/`, `3-resources/`, `4-archives/` | You and the assistant |
| Breadth (an AI-kept wiki) | `wiki/` | The assistant writes; you review |
| Depth (Zettelkasten) | `zettelkasten/` with `_inbox/`, `literature/`, `permanent/`, `mocs/`, `_templates/` | You; the assistant drafts into `_inbox/` only |

Plus `identity/`, for what this workspace is for and how work is done in it.

The assistant never writes into `zettelkasten/permanent/`. Autonomous work writes to
`3-resources/findings-staging/`; findings move to `3-resources/findings/` after review.

To let Connectome index a workspace's vault, point `CONNECTOME_VAULT_PATH` at it.

## Themes

A theme changes names, voice and emoji. It never changes what a seat may do. Three
presets ship in `templates/workspace/themes/`:

| Preset | Desk | Night work | Lead seat | Emoji |
|---|---|---|---|---|
| `neutral` (default) | Desk | Night shift | Host | none |
| `workshop` | Bench | Kiln | Foreman | yes |
| `observatory` | Dome | Night watch | Keeper | yes |

A theme file:

```yaml
schema: 1
id: mine
name: "Mine"
labels: { workspace: Workspace, interactive: Desk, autonomous: Night shift, orchestrator: Host, vault: Vault }
voice: { tone: "Calm and brief.", address_user_as: "" }
emoji: { enabled: false, marks: {} }       # marks: role -> emoji
seat_names: { orchestrator: [Host, Lead] } # suggestions offered by the round-table interview
```

Copy a preset into your own folder to change it, and point `theme:` at the copy.

## Packs

`core` is always on. Other packs add skills, agents, commands and hooks for one kind of
work. Adding or removing a pack is always shown to you and confirmed; nothing turns a
pack on silently, including packs added later.

## Privacy

Manifests, rosters, custom themes and vaults are personal data. The skill and the loader
keep them out of the repository: a vault or roster path inside the repository is
refused.
