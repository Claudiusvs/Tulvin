---
name: workspace
description: >-
  Create or change a Tulvin workspace: a self-contained area with its own vault folder, Round Table, theme, interactive and autonomous harness settings, memory namespace and packs. A short interview fills in workspace.yaml from templates/workspace/, copies the vault skeleton and picks or writes a theme, all into the user's own folders. Shows every file and folder before writing and writes only after a yes. USE WHEN the user says "create a workspace", "new workspace", "set up a vault for X", "change my workspace's theme", "rename a workspace", "turn on night work for this workspace", "add a pack to this workspace", or reaches the workspace stage of /tulvin:setup. NOT FOR naming the agents themselves (use round-table), filling in the user's Soma (use the setup interview) or deciding where a note belongs inside a vault (use notes).
---

# Workspace

A workspace bundles one vault, one Round Table, one theme and its harness settings.
Connectome memory and the user's Soma are shared by every workspace; each workspace
tags what it writes with its own memory namespace. Read
`templates/workspace/README.md` in the Tulvin repository (or the plugin's own copy)
first, then `docs/workspaces.md` if a question comes up that it does not answer.

## Where the results go

Never write into the Tulvin repository or the public plugin. The loader refuses a vault
or roster inside the repository.

| What | Default path |
|---|---|
| Manifest | `~/.tulvin/workspaces/<id>/workspace.yaml` |
| Roster | `~/.tulvin/workspaces/<id>/round-table/roster.yaml` |
| Custom theme | `~/.tulvin/workspaces/<id>/theme.yaml` |
| Vault | Whatever the user chooses, e.g. `~/Tulvin/<id>/vault` |

If `TULVIN_DATA_DIR` is set, use it in place of `~/.tulvin`.

## Interview

Ask one question at a time. Offer choices with a recommendation, and accept "you pick".

1. **Purpose and name.** What is this workspace for? Suggest a name and an id
   (lowercase, hyphens) from the answer.
2. **Vault.** New folder from the skeleton (recommended), or an existing folder? For an
   existing one, set `layout: custom` and copy nothing into it.
3. **Theme.** Show the presets in `templates/workspace/themes/` with their one-line
   descriptions: `neutral` (default, no emoji), `workshop`, `observatory`. Or build a
   custom one: labels for workspace, desk, night work, lead seat and vault; a tone; emoji
   on or off.
4. **Round Table.** Reuse an existing roster, start a new one (hand over to the
   `round-table` skill, then come back), or none for now.
5. **Night work.** Should scheduled (autonomous) work run for this workspace? Default
   off. If on: time zone, quiet hours, which stations.
6. **Memory.** Namespace (default: the id). Should recall also search other
   workspaces when this one has no answer? Default yes.
7. **Packs.** `core` is always on. List the other installed packs with one line each and
   ask which to enable. Never enable a pack the user did not name.

## Writing the files

1. Fill `workspace.example.yaml` with the answers. Drop its comments only if the user
   asks.
2. **Show the plan before writing:** every file and folder that will be created or
   changed, with full paths, and the manifest's text. Write only after the user says yes.
3. If a file already exists, show a diff and ask before replacing it. Never delete a
   vault folder or note; to retire something, move it to `4-archives/`.
4. Copy the vault skeleton (`templates/workspace/vault/`) only into an empty or new
   folder. Never overwrite notes.
5. Validate: `bun packages/soma/workspace-manifest.ts <manifest>`. Fix every error and
   show the warnings to the user.

## Changing an existing workspace

Read its `workspace.yaml`, ask what to change, show the diff, and write after a yes.
Adding or removing a pack, turning night work on, or changing the namespace is always
named to the user and confirmed; none of these happen silently. A namespace change does
not move old memories: say so.

## Rules

- Personal data (names, paths, themes, rosters) stays in the user's folders.
- A theme changes names, voice and emoji only. It never changes what a seat is allowed
  to do.
- The assistant never writes into the vault's `zettelkasten/permanent/`.
