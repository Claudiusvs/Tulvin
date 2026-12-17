#!/usr/bin/env bash
# new-pack.sh <name> "<description>": start a new Tulvin pack that needs Core only.
# The dependency check (scripts/check-pack-deps.ts) finds it automatically.
set -euo pipefail
name="${1:?usage: new-pack.sh <name> \"<description>\"}"
desc="${2:?usage: new-pack.sh <name> \"<description>\"}"
[[ "$name" =~ ^[a-z][a-z0-9-]*$ ]] || { echo "pack name must be lowercase-kebab: $name" >&2; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$root/packs/$name"
[[ "$name" == core ]] && { echo "core is the repository root, not a pack folder" >&2; exit 2; }
[[ -e "$dir" ]] && { echo "packs/$name already exists" >&2; exit 2; }
# JSON string encoding is also valid YAML double-quoted, so one escape serves both files.
qdesc="$(DESC="$desc" bun -e 'process.stdout.write(JSON.stringify(process.env.DESC))')"
mkdir -p "$dir/.claude-plugin" "$dir/skills" "$dir/agents" "$dir/commands"
cat > "$dir/pack.yaml" <<YAML
name: $name
description: $qdesc
# Packs this pack needs to work, besides Core (always assumed).
requires: []
# Packs it uses when installed; say in the text what happens without them.
optional: []
YAML
cat > "$dir/.claude-plugin/plugin.json" <<JSON
{
  "name": "tulvin-$name",
  "version": "0.1.0",
  "description": $qdesc,
  "license": "Apache-2.0"
}
JSON
cat > "$dir/README.md" <<MD
# Tulvin pack: $name

$desc

**This pack needs:** Core only.

To use a skill, agent or command from another pack, declare it in \`pack.yaml\`:
under \`requires\` if this pack can't work without it, or \`optional\` if it works
without it (then say in the text what happens when it's missing). The check
\`bun scripts/check-pack-deps.ts\` fails on any undeclared use.
MD
echo "Created packs/$name. Add it to .claude-plugin/marketplace.json to publish it."
