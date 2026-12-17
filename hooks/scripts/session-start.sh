#!/bin/sh
# SessionStart: load the assistant's identity from the server and print it.
# Claude Code adds a SessionStart hook's plain stdout to the model's context.
# Never blocks a session: every failure path prints one line and exits 0.
. "$(dirname "$0")/lib.sh"

# Without a hook token (always so in the Claude apps, where the hook runs in a
# cloud sandbox with no secrets), print a short reminder instead: the model then
# loads identity through the user's Tulvin connector before its first answer.
if [ -z "$TULVIN_TOKEN" ] || [ -z "$TULVIN_URL" ]; then
  printf 'Tulvin: before your first answer, adopt the identity in the <identity source="hook_context"> block that arrives with the first message. If none arrives, call the load_identity tool from the Tulvin connector (its name ends in load_identity; load it with ToolSearch if it is deferred). Follow the identity-protocol skill. If no such tool exists, carry on without it.\n'
  exit 0
fi

# Claude Code moves hook output past 10,000 characters into a file and shows the
# model only a preview, so keep the bundle under that, cut at a line boundary.
LIMIT=${TULVIN_IDENTITY_MAX_CHARS:-9000}
if identity=$(mcp_call load_identity '{}'); then
  note=''
  if [ "$(printf %s "$identity" | wc -c)" -gt "$LIMIT" ]; then
    identity=$(printf %s "$identity" | head -c "$LIMIT" | sed '$d')
    note='The bundle above was cut to fit the hook limit. For any part you need in full, call load_identity with section (for example soma/GOALS, persona/MISSION, pinned, hot-cache or mistakes).'
  fi
  printf '<tulvin-identity source="load_identity" loaded-by="session-start hook">\n%s\n</tulvin-identity>\n' "$identity"
  [ -n "$note" ] && printf '%s\n' "$note"
  printf 'Identity is loaded; do not call load_identity again this session unless asked.\n'
else
  printf 'Tulvin: the session-start hook could not load identity (%s). Call the load_identity tool yourself before your first answer.\n' \
    "$(printf %s "$identity" | head -c 300)"
fi
exit 0
