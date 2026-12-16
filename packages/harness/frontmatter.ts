/**
 * frontmatter.ts — minimal flat YAML frontmatter for harness Markdown files.
 *
 * Findings, inbox requests, briefs and reports are all Markdown files that
 * open with a `---` block of `key: value` lines. Values are single-line
 * strings; nested YAML is deliberately unsupported so every file stays
 * readable and editable by hand (and by an interactive Claude session).
 */

/** A parsed document: flat frontmatter plus the Markdown body after it. */
export interface FrontmatterDocument {
  data: Record<string, string>;
  body: string;
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Parse a document. Returns null when it does not open with a frontmatter block. */
export function parseFrontmatter(content: string): FrontmatterDocument | null {
  const m = content.match(FM_RE);
  if (!m) return null;
  const data: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const eq = line.indexOf(':');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    if (!key || key.startsWith('#')) continue;
    data[key] = unquote(line.slice(eq + 1).trim());
  }
  return { data, body: content.slice(m[0].length).replace(/^\r?\n/, '') };
}

/** Read one field, or undefined when absent or when there is no frontmatter. */
export function frontmatterField(content: string, field: string): string | undefined {
  return parseFrontmatter(content)?.data[field];
}

/**
 * Serialise frontmatter + body. Undefined values are dropped; newlines in
 * values are collapsed to spaces so the block stays flat.
 */
export function serializeFrontmatter(
  data: Record<string, string | number | boolean | undefined>,
  body: string,
): string {
  const lines = ['---'];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    lines.push(`${k}: ${String(v).replace(/\r?\n/g, ' ').trim()}`);
  }
  lines.push('---', '', body.replace(/^\n+/, ''));
  const out = lines.join('\n');
  return out.endsWith('\n') ? out : out + '\n';
}

/** First Markdown `# ` heading of a body, if any. */
export function firstHeading(body: string): string | undefined {
  const m = body.match(/^#{1,6}\s+(.+?)\s*$/m);
  return m ? m[1] : undefined;
}

/** First non-heading, non-empty paragraph line of a body, trimmed to `max` chars. */
export function firstSentence(body: string, max = 160): string | undefined {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('---')) continue;
    const clean = line.replace(/^[-*]\s+/, '');
    return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
  }
  return undefined;
}

function unquote(v: string): string {
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}
