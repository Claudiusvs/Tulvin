#!/bin/sh
# Stop / SessionEnd: store a short record of the session with `remember`.
#   capture.sh end   — at SessionEnd (Claude Code): always, if the session had a request
#   capture.sh stop  — after each turn: a checkpoint every TULVIN_CHECKPOINT_TURNS turns,
#                      so surfaces where SessionEnd may not fire (Cowork) still capture
# Nightly consolidation on the server turns these episodic records into facts.
# Never blocks: all failures exit 0 silently (stderr only).
. "$(dirname "$0")/lib.sh"

mode=${1:-end}
[ -n "$TULVIN_TOKEN" ] && [ -n "$TULVIN_URL" ] || exit 0
[ "${CLAUDE_PLUGIN_OPTION_CAPTURE_SESSIONS:-true}" = false ] && exit 0

TJ_IN=$(cat); export TJ_IN
[ "$(json_field stop_hook_active)" = true ] && exit 0
sid=$(json_field session_id)
cwd=$(json_field cwd)
transcript=$(json_field transcript_path)
reason=$(json_field reason)
last_reply=$(json_field last_assistant_message)
[ -n "$sid" ] || exit 0

# Per-session turn counter, so `stop` checkpoints are rare and `end` knows the count.
mkdir -p "$TULVIN_STATE_DIR/sessions" 2>/dev/null
state="$TULVIN_STATE_DIR/sessions/$(printf %s "$sid" | tr -cd 'A-Za-z0-9._-')"
turns=0; captured=0
[ -f "$state" ] && read -r turns captured < "$state"
every=${TULVIN_CHECKPOINT_TURNS:-20}

if [ "$mode" = stop ]; then
  turns=$((turns + 1))
  printf '%s %s\n' "$turns" "$captured" > "$state"
  [ $((turns - captured)) -ge "$every" ] || exit 0
fi

# First and last user request, and the last reply, from the transcript (JSONL).
excerpt() {
  [ -n "$transcript" ] && [ -f "$transcript" ] || return 0
  TJ_IN=$transcript; export TJ_IN
  case $(json_engine) in
    jq) jq -rs '
        def txt: if type=="string" then . else (map(select(.type=="text") | .text) | join(" ")) end;
        [ .[] | select(.type=="user") | .message.content | txt | select(length>0 and (startswith("<")|not)) ] as $u
        | [ .[] | select(.type=="assistant") | .message.content | txt | select(length>0) ] as $a
        | "First request: " + (($u|first) // "" | .[0:300]) + "\nLast request: " + (($u|last) // "" | .[0:300])
          + "\nLast reply: " + (($a|last) // "" | .[0:600])' "$transcript" 2>/dev/null ;;
    node) js_run 'const fs=require("fs");const L=fs.readFileSync(env("TJ_IN"),"utf8").split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l)}catch(e){return null}}).filter(Boolean);
      const txt=c=>typeof c==="string"?c:(Array.isArray(c)?c.filter(x=>x.type==="text").map(x=>x.text).join(" "):"");
      const u=L.filter(e=>e.type==="user").map(e=>txt(e.message&&e.message.content)).filter(t=>t&&!t.startsWith("<"));
      const a=L.filter(e=>e.type==="assistant").map(e=>txt(e.message&&e.message.content)).filter(Boolean);
      out("First request: "+(u[0]||"").slice(0,300)+"\nLast request: "+(u[u.length-1]||"").slice(0,300)+"\nLast reply: "+(a[a.length-1]||"").slice(0,600))' ;;
    python3) python3 -c 'import json,os
L=[]
for l in open(os.environ["TJ_IN"],encoding="utf-8"):
  try: L.append(json.loads(l))
  except Exception: pass
def txt(c): return c if isinstance(c,str) else " ".join(x.get("text","") for x in (c or []) if isinstance(x,dict) and x.get("type")=="text")
u=[t for t in (txt((e.get("message") or {}).get("content")) for e in L if e.get("type")=="user") if t and not t.startswith("<")]
a=[t for t in (txt((e.get("message") or {}).get("content")) for e in L if e.get("type")=="assistant") if t]
print("First request: "+(u[0] if u else "")[:300]+"\nLast request: "+(u[-1] if u else "")[:300]+"\nLast reply: "+(a[-1] if a else "")[:600],end="")' 2>/dev/null ;;
  esac
}
body=$(excerpt)
if [ -n "$last_reply" ]; then
  body=$(printf '%s' "$body" | sed '/^Last reply: /,$d'; printf '\nLast reply: %.600s' "$last_reply")
fi
case $body in *"First request: "?*) ;; *) [ "$mode" = end ] && exit 0 ;; esac

client=${CLAUDE_CODE_ENTRYPOINT:-claude-code}
if [ "$mode" = end ]; then
  head="Session ended in $client (project: $(basename "${cwd:-unknown}"); session: $sid; reason: ${reason:-unknown}; turns: $turns)."
else
  head="Session checkpoint in $client (project: $(basename "${cwd:-unknown}"); session: $sid; turn $turns)."
fi
# remember takes at most 4000 characters; the excerpt is far below that, but cap it anyway.
TJ_IN=$(printf '%s\n%s' "$head" "$body" | head -c 3900); export TJ_IN
content=$(json_quote)
TJ_IN=$client; export TJ_IN
client_tag=$(json_quote)

# The server sets the memory's source from the caller; tags mark it as a hook capture.
if result=$(mcp_call remember "{\"content\":$content,\"kind\":\"event\",\"tags\":[\"session-capture\",\"plugin-hook\",$client_tag]}"); then
  printf '%s %s\n' "$turns" "$turns" > "$state"
else
  # Keep the cadence on failure too: one attempt per checkpoint, never one per turn.
  printf '%s %s\n' "$turns" "$turns" > "$state"
  printf 'tulvin capture: %s\n' "$result" >&2
fi
[ "$mode" = end ] && rm -f "$state"
exit 0
