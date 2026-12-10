# Shared helpers for the Tulvin plugin hooks. POSIX sh + curl; no Bun.
#
# Configuration arrives from the plugin's userConfig as environment variables
# (Claude Code sets CLAUDE_PLUGIN_OPTION_<KEY> for every hook):
#   CLAUDE_PLUGIN_OPTION_CONNECTOME_URL    the MCP endpoint, ending in /mcp
#   CLAUDE_PLUGIN_OPTION_HOOK_URL          endpoint for the hooks; empty = CONNECTOME_URL
#   CLAUDE_PLUGIN_OPTION_CONNECTOME_TOKEN  bearer token; empty = hooks stay silent
#   CLAUDE_PLUGIN_OPTION_CAPTURE_SESSIONS  "false" turns capture off
#
# JSON is handled by the first of jq, node, python3 or (macOS) osascript that
# exists, so the hooks need nothing a stock Mac or Linux box lacks. Input to
# every JSON helper travels in the TJ_IN environment variable, never on a
# command line, so no value is ever re-parsed by a shell.

TULVIN_URL=${CLAUDE_PLUGIN_OPTION_HOOK_URL:-${CLAUDE_PLUGIN_OPTION_CONNECTOME_URL:-}}
TULVIN_TOKEN=${CLAUDE_PLUGIN_OPTION_CONNECTOME_TOKEN:-}
TULVIN_STATE_DIR=${CLAUDE_PLUGIN_DATA:-${XDG_CACHE_HOME:-$HOME/.cache}/tulvin-plugin}

# Which JSON engine to use. Cached in TULVIN_JSON.
json_engine() {
  if [ -n "${TULVIN_JSON:-}" ]; then printf %s "$TULVIN_JSON"; return; fi
  if command -v jq >/dev/null 2>&1; then TULVIN_JSON=jq
  elif command -v node >/dev/null 2>&1; then TULVIN_JSON=node
  elif command -v python3 >/dev/null 2>&1 && python3 -c 'import json' >/dev/null 2>&1; then TULVIN_JSON=python3
  elif [ "$(uname -s)" = Darwin ] && command -v osascript >/dev/null 2>&1; then TULVIN_JSON=osascript
  else TULVIN_JSON=none
  fi
  printf %s "$TULVIN_JSON"
}

# js_run <program>: run a JavaScript program that reads process.env-style input
# through the `env(name)` helper and prints its result. Used for node and JXA.
js_run() {
  case $(json_engine) in
    node) node -e "const env=(k)=>process.env[k]??'';const out=(s)=>process.stdout.write(String(s));$1" ;;
    osascript) osascript -l JavaScript -e "ObjC.import('Foundation');function env(k){const v=\$.NSProcessInfo.processInfo.environment.objectForKey(k);return v?ObjC.unwrap(v):''}let __o='';function out(s){__o+=String(s)};$1;__o" ;;
  esac
}

# json_quote: TJ_IN -> a JSON string literal.
json_quote() {
  case $(json_engine) in
    jq) printf %s "$TJ_IN" | jq -Rs . ;;
    python3) python3 -c 'import json,os,sys;sys.stdout.write(json.dumps(os.environ.get("TJ_IN","")))' ;;
    node|osascript) js_run 'out(JSON.stringify(env("TJ_IN")))' ;;
    *) printf '"%s"' "$(printf %s "$TJ_IN" | tr -d '\000-\037"\\' )" ;;
  esac
}

# json_field <key>: top-level string/number field of the JSON object in TJ_IN.
json_field() {
  TJ_KEY=$1; export TJ_KEY
  case $(json_engine) in
    jq) printf %s "$TJ_IN" | jq -r --arg k "$1" '.[$k] // empty | tostring' 2>/dev/null ;;
    python3) python3 -c 'import json,os,sys
try:
  v=json.loads(os.environ.get("TJ_IN","")).get(os.environ["TJ_KEY"])
  sys.stdout.write("" if v is None else str(v))
except Exception: pass' ;;
    node|osascript) js_run 'try{const v=JSON.parse(env("TJ_IN"))[env("TJ_KEY")];if(v!=null)out(v)}catch(e){}' ;;
  esac
}

# mcp_text: the JSON-RPC response in TJ_IN -> its text content, or "ERROR: ...".
mcp_text() {
  case $(json_engine) in
    jq) printf %s "$TJ_IN" | jq -r 'if .error then "ERROR: " + (.error.message // "unknown")
        else ((.result.content // []) | map(select(.type=="text") | .text) | join("\n")) as $t
          | if .result.isError then "ERROR: " + $t else $t end end' 2>/dev/null ;;
    python3) python3 -c 'import json,os,sys
try:
  r=json.loads(os.environ.get("TJ_IN",""))
  if "error" in r: sys.stdout.write("ERROR: "+str(r["error"].get("message","unknown")))
  else:
    t="\n".join(c.get("text","") for c in r.get("result",{}).get("content",[]) if c.get("type")=="text")
    sys.stdout.write(("ERROR: " if r.get("result",{}).get("isError") else "")+t)
except Exception: sys.stdout.write("ERROR: unreadable response")' ;;
    node|osascript) js_run 'try{const r=JSON.parse(env("TJ_IN"));if(r.error)out("ERROR: "+(r.error.message||"unknown"));else{const t=((r.result||{}).content||[]).filter(c=>c.type==="text").map(c=>c.text).join("\n");out((r.result&&r.result.isError?"ERROR: ":"")+t)}}catch(e){out("ERROR: unreadable response")}' ;;
    *) printf 'ERROR: no JSON tool (jq, node, python3) found' ;;
  esac
}

# The last JSON-RPC message in a response body that may be plain JSON or SSE.
rpc_body() {
  case $1 in
    event:*|data:*|:*) printf %s "$1" | sed -n 's/^data: \{0,1\}//p' | tail -n 1 ;;
    *) printf %s "$1" ;;
  esac
}

# mcp_call <tool> <arguments-json>: prints the tool's text, or "ERROR: ..." and
# returns 1. One short-lived MCP session per call: initialize, initialized,
# tools/call, then delete the session.
mcp_call() {
  _tool=$1; _args=${2:-'{}'}
  [ -n "$TULVIN_URL" ] || { printf 'ERROR: connectome_url is not set'; return 1; }
  [ -n "$TULVIN_TOKEN" ] || { printf 'ERROR: no hook token set'; return 1; }
  command -v curl >/dev/null 2>&1 || { printf 'ERROR: curl not found'; return 1; }

  _hdr=$(mktemp "${TMPDIR:-/tmp}/tulvin-hdr.XXXXXX") || return 1
  _auth="Authorization: Bearer $TULVIN_TOKEN"
  _acc='Accept: application/json, text/event-stream'
  _ct='Content-Type: application/json'

  _init=$(curl -sS -m 8 -D "$_hdr" -H "$_auth" -H "$_acc" -H "$_ct" -X POST "$TULVIN_URL" \
    --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"tulvin-plugin-hook","version":"0.1.0"}}}' 2>&1)
  _rc=$?
  _status=$(sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p' "$_hdr" | tr -d '\r')
  _sid=$(tr -d '\r' < "$_hdr" | sed -n 's/^[Mm][Cc][Pp]-[Ss][Ee][Ss][Ss][Ii][Oo][Nn]-[Ii][Dd]: *//p' | tail -n 1)
  rm -f "$_hdr"
  if [ $_rc -ne 0 ] || [ "${_status:-0}" -ge 400 ]; then
    printf 'ERROR: initialize failed (HTTP %s) %s' "${_status:-none}" "$(printf %s "$_init" | head -c 200)"
    return 1
  fi
  _sidh="Mcp-Session-Id: $_sid"
  [ -n "$_sid" ] || _sidh='X-Tulvin-No-Session: 1'

  curl -sS -m 5 -o /dev/null -H "$_auth" -H "$_acc" -H "$_ct" -H "$_sidh" -H 'MCP-Protocol-Version: 2025-06-18' \
    -X POST "$TULVIN_URL" --data '{"jsonrpc":"2.0","method":"notifications/initialized"}' 2>/dev/null

  _resp=$(curl -sS -m 15 -H "$_auth" -H "$_acc" -H "$_ct" -H "$_sidh" -H 'MCP-Protocol-Version: 2025-06-18' \
    -X POST "$TULVIN_URL" \
    --data "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$_tool\",\"arguments\":$_args}}" 2>&1)
  _rc=$?

  [ -n "$_sid" ] && curl -sS -m 3 -o /dev/null -H "$_auth" -H "$_sidh" -X DELETE "$TULVIN_URL" 2>/dev/null

  if [ $_rc -ne 0 ]; then printf 'ERROR: %s' "$(printf %s "$_resp" | head -c 200)"; return 1; fi
  TJ_IN=$(rpc_body "$_resp"); export TJ_IN
  _text=$(mcp_text)
  printf %s "$_text"
  case $_text in ERROR:*) return 1 ;; esac
  return 0
}
