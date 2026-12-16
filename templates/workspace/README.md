# Workspace templates

A **workspace** is one self-contained, themeable area of your life or work: its own
vault, its own interactive and autonomous harness settings, its own Round Table and a
theme. Connectome memory and your Soma are shared by every workspace; each workspace
writes its memories under its own namespace.

Run the `workspace` skill to create one by interview. It reads these templates and
writes the results into **your** folders, never into this repository.

| Template | Becomes |
|---|---|
| `workspace.example.yaml` | `~/.tulvin/workspaces/<id>/workspace.yaml`: the manifest |
| `vault/` | Your vault, at the path the manifest names |
| `themes/<preset>.yaml` | Used by name (`theme: neutral`), or copied to your own theme file and edited |
| `../round-table/` | The roster the manifest points to |

Theme presets: `neutral` (plain, no emoji, the default), `workshop` and `observatory`.

Check a manifest before you use it:

```bash
bun packages/soma/workspace-manifest.ts ~/.tulvin/workspaces/studio/workspace.yaml
```

Full guide: [docs/workspaces.md](../../docs/workspaces.md).
