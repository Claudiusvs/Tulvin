---
description: Set up Tulvin interactively — identity, workspaces, and server configuration, entirely in chat.
---

Run the Tulvin setup flow from the `setup` skill.

Start by asking three quick questions (mode, surfaces, and expansion packs),
then work through each stage in order: Soma identity interview, workspace
configuration, Round Table personas, surfaces and privacy choices, and finally
the terminal commands for the server and Claude Code connector.

No terminal is needed for the identity and workspace stages; exact commands are
provided for the install stages. After each terminal block, ask the user to
share the output before continuing.

If the Connectome connector is available in this session, use the `remember`
tool to save Soma files directly — do not ask the user to copy files by hand
when the connector can do it.

When setup is complete, confirm which expansion packs are active, remind the
user to call `load_identity` at the start of future chats (or install the
session-start hook), and offer a link to `docs/setup/browser-assist.md` for the
Claude apps public-listener guide.
