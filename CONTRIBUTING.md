# Contributing

Issues and pull requests are welcome.

## Before you open a pull request

```bash
bun install
bun run typecheck   # strict TypeScript, no errors
bun run test        # every test file runs in its own process; all must pass
```

- **Retrieval changes** should come with a recall-evaluation run (`packages/connectome/eval/`), so the effect is measured rather than assumed.
- **New memory behaviour** should come with tests in `packages/connectome/__tests__/`.
- **Keep it vanilla.** Nothing personal belongs in this repository: no names, no private paths, no identity content. Identity lives in each user's own copy of `templates/soma/`.

## Packs

Tulvin is **Core** (the repository root: memory, identity, the shared roles, the
Round Table framework, workspaces and setup) plus **packs** under `packs/`:
Research & Academic, Learning, Engineering and Autonomous. Each pack is its own
plugin in the marketplace.

**No pack depends on another silently.** Each pack's `pack.yaml` lists the packs
it needs (`requires`) and the ones it uses when they are installed (`optional`,
and the text then says what happens without them). Core requires nothing.
`bun run packs:check` scans every skill, agent, command and hook for references
to another pack and fails on any that isn't declared. It runs in CI. It finds
packs by scanning `packs/`, so a new pack is checked with no setup.

To start a pack: `bun run packs:new <name> "<description>"`. It creates the
folders, a `pack.yaml` that needs Core only, a plugin manifest and a README.
Then add it to `.claude-plugin/marketplace.json`.

## Reporting bugs

Open an issue with what you ran, what you expected, and what happened, including the relevant server log lines. Security issues go through [SECURITY.md](SECURITY.md) instead.
