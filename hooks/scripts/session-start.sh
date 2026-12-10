#!/bin/sh
# SessionStart: load the assistant's identity from the server and print it.
# Claude Code adds a SessionStart hook's plain stdout to the model's context.
# Never blocks a session: every failure path prints one line and exits 0.
. "$(dirname "$0")/lib.sh"

# Hooks are opt-in: without a token the identity-protocol skill does the work.
[ -n "$TULVIN_TOKEN" ] || exit 0
[ -n "$TULVIN_URL" ] || exit 0

if [ -n "${CLAUDE_PLUGIN_OPTION_PERSONA:-}" ]; then
  TJ_IN=$CLAUDE_PLUGIN_OPTION_PERSONA; export TJ_IN
  args="{\"persona\":$(json_quote)}"
else
  args='{}'
fi

if identity=$(mcp_call load_identity "$args"); then
  printf '<tulvin-identity source="load_identity" loaded-by="session-start hook">\n%s\n</tulvin-identity>\n' "$identity"
  printf 'Identity is loaded; do not call load_identity again this session unless asked.\n'
else
  printf 'Tulvin: the session-start hook could not load identity (%s). Call the load_identity tool yourself before your first answer.\n' \
    "$(printf %s "$identity" | head -c 300)"
fi
exit 0
