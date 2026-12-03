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

## Reporting bugs

Open an issue with what you ran, what you expected, and what happened, including the relevant server log lines. Security issues go through [SECURITY.md](SECURITY.md) instead.
