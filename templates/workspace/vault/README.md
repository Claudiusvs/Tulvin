# Vault

A workspace vault: plain markdown, readable in Obsidian or any editor. It has three
layers and one appendix.

| Folder | Layer | Who writes |
|---|---|---|
| `0-inbox/` … `4-archives/` | **Action (PARA):** projects, areas, resources, archives | You and the assistant |
| `wiki/` | **Breadth:** an AI-kept wiki built from what lands in the inbox | The assistant writes, you review |
| `zettelkasten/` | **Depth:** your own atomic notes, linked by hand | You. The assistant may draft into `_inbox/` only |
| `identity/` | Appendix: notes about this workspace's purpose and conventions | You |

Rules the assistant keeps here:

1. It never writes into `zettelkasten/permanent/`.
2. Every link it adds says why the two notes are linked.
3. Claims it writes carry a source, or are marked unverified.
4. File names are lowercase with hyphens; dated files start `YYYY-MM-DD-`.

Copy this folder to the path in your `workspace.yaml` (the `workspace` skill does it
for you). Connectome can index it: set `CONNECTOME_VAULT_PATH` to this folder.
