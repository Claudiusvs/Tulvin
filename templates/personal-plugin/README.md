# Your own Tulvin plugin, kept up to date

Tulvin's plugins (Core and the packs) install from this repository's marketplace and update
by themselves. This template is for the next step: making Tulvin **yours** (your voice, your
house rules, your own agents and skills) without losing those updates.

The idea is simple. You never edit or copy Tulvin's files. You write a thin layer of your own,
and a build puts it on top of Tulvin's current files every time:

```
Tulvin (public, updates)  ─┐
                           ├─► build ─► plugin/ ─► your private marketplace ─► Claude apps
your layer (private)      ─┘     (GitHub Actions, on every change and daily)
```

## What goes in your layer

| You want to… | Put it in | Effect |
|---|---|---|
| Add to one of Tulvin's agents (who calls it, your style, your tools) | `packs/personal/agent-overlays/<agent>.md` | Its frontmatter extends the agent's and its text is added at the end. The agent still gets Tulvin's updates. |
| Add to one of Tulvin's skills | `packs/personal/skill-overlays/<skill>.md` | The same, for `skills/<skill>/SKILL.md`. |
| Add your own agents, skills or commands | `packs/personal/agents/`, `skills/`, `commands/` | Added to the plugin. |
| Leave out a Tulvin pack or item | `packs/exclude.txt` | Lines like `packs/engineering` or `agents/communications.md`. |
| Replace a Tulvin item completely | a file with the same name in your pack | Allowed, and the build lists it, but that item stops receiving Tulvin's updates. Prefer an overlay. |

An overlay's frontmatter can use `description_append: "…"` to add to the description, any other
key to replace that key (for example `model`), and `key: null` to remove one (for example
`tools: null` to lift a tool allowlist). If Tulvin renames or removes the agent or skill an
overlay targets, the build fails and tells you, rather than dropping your layer silently. The two
`*.md.example` files show the shape; rename one to `.md` to use it.

Your layer can mention items from Tulvin's packs; declare those packs in your `pack.yaml`
(`requires:`, or `optional:` if it works without them), as every Tulvin pack does.

## Set it up once

1. Create a **private** GitHub repository and copy this folder's contents into it.
2. Add Tulvin as a submodule named `tulvin`:
   `git submodule add https://github.com/Claudiusvs/Tulvin.git tulvin`
3. Edit `packs/plugin.json` (your name) and `.claude-plugin/marketplace.json`.
4. Build once and commit the result: `sh tulvin/scripts/personal-plugin/build.sh`, then commit
   `plugin/` with everything else and push. From then on GitHub Actions rebuilds it.
5. In claude.ai or the desktop app: *Customize → Plugins → Add → Add marketplace*, enter
   `you/your-repo`, connect GitHub and give the Claude GitHub App access to the repository when
   asked, turn on **Sync automatically**, and install `tulvin`. Don't also install Tulvin's own
   `tulvin` plugin: yours already contains it.

The iPhone app and Claude Code (signed in to the same account) get the plugin from your account.

## How updates reach you

- **Your change:** push to `main`; the workflow rebuilds `plugin/` and commits it; the Claude apps
  sync it.
- **Tulvin's change:** once a day the workflow moves `tulvin/` to Tulvin's latest `main`, rebuilds
  and commits. Delete the `schedule:` block in `.github/workflows/build-plugin.yml` to move the
  submodule yourself instead.

The plugin carries no `version`, so installs follow your commits.

`/tulvin:setup` walks you through this, and the `round-table` skill writes named seats into your
layer the same way.
