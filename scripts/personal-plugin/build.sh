#!/bin/sh
# build.sh — build YOUR personal Tulvin plugin: Tulvin's public Core and packs, with your
# own layer on top, as one plugin you can serve from your own (private) marketplace.
# Because your layer sits on top instead of replacing Tulvin's files, Tulvin's updates
# keep reaching you: move the Tulvin pin, rebuild, push. See templates/personal-plugin/.
#
# Layers, in order:
#   1. Tulvin Core      <tulvin>/{skills,agents,commands,hooks}
#   2. Tulvin packs     <tulvin>/packs/<pack>/...  (drop one with "packs/<pack>" in exclude.txt)
#   3. your packs       <packs>/<pack>/{skills,agents,commands,hooks}: new items, or an item
#                       with the same name as Tulvin's, which then REPLACES it (listed)
#   4. exclude.txt      lines like "agents/orchestrator.md" or "packs/engineering" drop items
#   5. overlays         <packs>/<pack>/agent-overlays/<name>.md and skill-overlays/<name>.md
#                       are added on top of Tulvin's agent or skill (apply-overlays.ts)
# Then the pack-dependency check runs on the merged result, and the plugin is written.
#
# Env (paths default to your repository's layout from templates/personal-plugin):
#   REPO    your repository root (default: current directory)
#   TULVIN  Tulvin checkout, usually a git submodule (default: $REPO/tulvin)
#   PACKS   your packs, plugin.json and exclude.txt (default: $REPO/packs)
#   OUT     where the plugin is written (default: $REPO/plugin)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "${REPO:-.}" && pwd)
tulvin=${TULVIN:-$repo/tulvin}
packs=${PACKS:-$repo/packs}
out=${OUT:-$repo/plugin}
[ -f "$tulvin/pack.yaml" ] && [ -d "$tulvin/packs" ] || {
  echo "build refused: Tulvin not found at $tulvin (git submodule update --init?)" >&2; exit 1; }
[ -f "$packs/plugin.json" ] || { echo "build refused: $packs/plugin.json is missing (copy it from templates/personal-plugin/)" >&2; exit 1; }

stage=$(mktemp -d); tmp=$(mktemp -d)
trap 'rm -rf "$stage" "$tmp"' EXIT
replaced=""

# copy_layer <from> <to>: skills/agents/commands item by item (yours replace Tulvin's of the
# same name, wherever it sits), hooks merged file by file, pack.yaml if present.
copy_layer() {
  from=$1; to=$2; mine=$3
  mkdir -p "$to"
  [ -f "$from/pack.yaml" ] && cp "$from/pack.yaml" "$to/pack.yaml"
  for sub in skills agents commands; do
    [ -d "$from/$sub" ] || continue
    mkdir -p "$to/$sub"
    for item in "$from/$sub"/*; do
      [ -e "$item" ] || continue
      b=$(basename "$item")
      if [ "$mine" = 1 ]; then
        for d in "$stage" "$stage"/packs/*; do
          [ -e "$d/$sub/$b" ] || continue
          rm -rf "$d/$sub/$b"; replaced="$replaced $sub/$b"
        done
      fi
      cp -R "$item" "$to/$sub/$b"
    done
  done
  if [ -d "$from/hooks" ]; then mkdir -p "$to/hooks"; cp -R "$from/hooks/." "$to/hooks/"; fi
}

copy_layer "$tulvin" "$stage" 0
for y in "$tulvin"/packs/*/pack.yaml; do
  [ -e "$y" ] || continue; p=$(dirname "$y"); copy_layer "$p" "$stage/packs/$(basename "$p")" 0
done
for y in "$packs"/*/pack.yaml; do
  p=$(dirname "$y"); n=$(basename "$p")
  if [ "$n" = core ]; then copy_layer "$p" "$stage" 1; else copy_layer "$p" "$stage/packs/$n" 1; fi
done
if [ -f "$packs/exclude.txt" ]; then
  sed 's/#.*//' "$packs/exclude.txt" | while read -r rel; do
    [ -n "$rel" ] || continue
    found=0
    for d in "$stage" "$stage"/packs/*; do [ -e "$d/$rel" ] && { rm -rf "$d/$rel"; found=1; }; done
    [ $found = 1 ] || echo "note: exclude.txt names $rel, which nothing has (stale line?)" >&2
  done
fi
# A pack you left out can't stay listed as optional anywhere (a pack that requires it
# still fails the check below, as it should).
STAGE="$stage" bun -e '
const fs=require("fs"),path=require("path");const st=process.env.STAGE;
const dirs=[st,...(fs.existsSync(path.join(st,"packs"))?fs.readdirSync(path.join(st,"packs")).map(p=>path.join(st,"packs",p)):[])];
const have=new Set(fs.existsSync(path.join(st,"packs"))?fs.readdirSync(path.join(st,"packs")):[]);
for (const d of dirs){const f=path.join(d,"pack.yaml");if(!fs.existsSync(f))continue;
 const t=fs.readFileSync(f,"utf8").replace(/^optional:\s*\[([^\]]*)\]/m,(m,l)=>"optional: ["+l.split(",").map(s=>s.trim()).filter(x=>x&&have.has(x.replace(/^["\x27]|["\x27]$/g,""))).join(", ")+"]");
 fs.writeFileSync(f,t);}'
bun "$here/apply-overlays.ts" "$packs" "$stage" || { echo "build refused: an overlay failed (see above)" >&2; exit 1; }
bun "$tulvin/scripts/check-pack-deps.ts" "$stage" || { echo "build refused: undeclared cross-pack use (see above)" >&2; exit 1; }

# Bundle Core and every pack into one plugin.
mkdir -p "$tmp/.claude-plugin" "$tmp/skills" "$tmp/agents" "$tmp/commands" "$tmp/hooks/scripts"
# No "version": marketplace installs then follow your commits, so every rebuild reaches you.
grep -v '"version"' "$packs/plugin.json" > "$tmp/.claude-plugin/plugin.json"
for p in "$stage" "$stage"/packs/*; do
  [ -f "$p/pack.yaml" ] || continue
  for sub in skills agents commands; do
    [ -d "$p/$sub" ] || continue
    for item in "$p/$sub"/*; do
      [ -e "$item" ] || continue
      b=$(basename "$item")
      [ -e "$tmp/$sub/$b" ] && { echo "build refused: $sub/$b exists in two packs" >&2; exit 1; }
      cp -R "$item" "$tmp/$sub/$b"
    done
  done
  if [ -d "$p/hooks/scripts" ]; then
    for s in "$p/hooks/scripts"/*; do
      [ -e "$s" ] || continue; b=$(basename "$s")
      [ -e "$tmp/hooks/scripts/$b" ] && { echo "build refused: hooks/scripts/$b exists in two packs" >&2; exit 1; }
      cp "$s" "$tmp/hooks/scripts/$b"
    done
  fi
done
STAGE="$stage" OUTF="$tmp/hooks/hooks.json" bun -e '
const fs=require("fs"),path=require("path");const st=process.env.STAGE;const merged={};const descs=[];
const dirs=[["core",st],...(fs.existsSync(path.join(st,"packs"))?fs.readdirSync(path.join(st,"packs")).sort().map(p=>[p,path.join(st,"packs",p)]):[])];
for (const [n,d] of dirs){const f=path.join(d,"hooks","hooks.json");if(!fs.existsSync(path.join(d,"pack.yaml"))||!fs.existsSync(f))continue;
 const j=JSON.parse(fs.readFileSync(f,"utf8"));if(j.description)descs.push(n+": "+j.description);
 for(const [ev,arr] of Object.entries(j.hooks||{})) (merged[ev]??=[]).push(...arr);}
fs.writeFileSync(process.env.OUTF,JSON.stringify({description:descs.join(" | "),hooks:merged},null,2)+"\n");'
find "$tmp" -name .DS_Store -delete
chmod +x "$tmp"/hooks/scripts/* 2>/dev/null || true
rm -rf "$out"; mkdir -p "$(dirname "$out")"; cp -R "$tmp" "$out"
echo "built $out from Tulvin $(git -C "$tulvin" rev-parse --short HEAD 2>/dev/null || echo '?') + your packs"
[ -z "$replaced" ] || echo "your items replacing Tulvin's (they won't get Tulvin's updates; an overlay would):$replaced"
