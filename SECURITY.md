# Security

Connectome stores whatever your agents remember, so treat a running instance as you would a database of personal notes.

## Running it safely

- **Set a token.** The MCP server refuses to start with the placeholder `change-me` or with no token at all. Generate one with `openssl rand -hex 32`.
- **Keep it local.** It binds to `127.0.0.1` by default, and Docker publishes it on `127.0.0.1:8766` only. If you expose it beyond your machine, put it behind TLS and a private network such as a VPN or Tailscale.
- **Keep `.env` and `data/` out of git.** Both are already in `.gitignore`.

## Reporting a vulnerability

Please report security issues privately through GitHub: **Security → Report a vulnerability** on this repository. Do not open a public issue. Reports are acknowledged within a few days.
