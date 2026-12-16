/**
 * finding-store.ts — filesystem-based findings pipeline.
 *
 * A three-stage pipeline for structured knowledge findings:
 *
 *   staging/  →  (validate)  →  findings/   (promoted: valid)
 *                             →  quarantine/ (rejected: invalid, with reason file)
 *
 * Each finding is a Markdown file with YAML frontmatter. Required fields
 * are configurable; a default validator checks for category, source,
 * confidence, and timestamp.
 *
 * Usage:
 * ```ts
 * const store = createFindingStore({
 *   stagingDir:    '/data/findings-staging',
 *   findingsDir:   '/data/findings',
 *   quarantineDir: '/data/findings-quarantine',
 * });
 *
 * // Promote valid findings, quarantine invalid ones (call on a timer):
 * await store.flush();
 *
 * // Write a new finding directly to staging:
 * store.write('my-finding', category, source, confidence, body);
 * ```
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

// ─── types ────────────────────────────────────────────────────────────────────

/** Standard finding frontmatter fields. */
export interface FindingFrontmatter {
  category: string;
  source: string;
  confidence: 'low' | 'medium' | 'high';
  timestamp: string;
  [key: string]: string | undefined;
}

/** Result of a single validate() call. */
export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

/** Options for createFindingStore(). */
export interface FindingStoreOptions {
  /** Directory where new findings are staged before validation. */
  stagingDir: string;
  /** Directory where validated findings are promoted to. */
  findingsDir: string;
  /** Directory where invalid findings are quarantined. */
  quarantineDir: string;
  /**
   * Custom validator. Receives raw file content; returns valid/reason.
   * Defaults to `defaultValidator` (checks category, source, confidence, timestamp).
   */
  validate?: (content: string) => ValidationResult;
  /**
   * Log function. Defaults to console.error with '[finding-store]' prefix.
   */
  log?: (msg: string) => void;
}

/** Handle returned by createFindingStore(). */
export interface FindingStoreHandle {
  /**
   * Scan the staging directory. Promote valid findings to findingsDir;
   * quarantine invalid ones (writes a .reason.txt alongside).
   * Returns counts of promoted and quarantined files.
   */
  flush(): Promise<{ promoted: number; quarantined: number }>;

  /**
   * Write a new finding file directly to the staging directory.
   * The filename will be `<slug>.md` (or `<date>-<slug>.md` if datestamped).
   * Returns the file name written (without directory).
   */
  write(options: WriteFindingOptions): string;
}

/** Options for FindingStoreHandle.write(). */
export interface WriteFindingOptions {
  /** Slug for the filename (will be sanitized). */
  slug: string;
  /** Prepend today's date to the filename: YYYY-MM-DD-<slug>.md. */
  datestamp?: boolean;
  /** Frontmatter fields. */
  frontmatter: Omit<FindingFrontmatter, 'timestamp'> & { timestamp?: string };
  /** Markdown body (after the closing ---). */
  body: string;
}

// ─── default validator ────────────────────────────────────────────────────────

const DEFAULT_VALID_CATEGORIES = [
  'NEWS', 'COMPETITOR', 'MARKET', 'ERROR', 'OPPORTUNITY',
  'TELEMETRY', 'RESOLVED', 'ADVISORY', 'WARNING',
];
const DEFAULT_VALID_CONFIDENCE = ['low', 'medium', 'high'];

function parseFrontmatter(content: string): Record<string, string> | null {
  const m = content.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const result: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const eq = line.indexOf(':');
    if (eq < 0) continue;
    result[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return result;
}

/** Default validator: requires category, source, confidence, timestamp. */
export function defaultValidator(content: string): ValidationResult {
  const fm = parseFrontmatter(content);
  if (!fm) return { valid: false, reason: 'Missing or malformed frontmatter' };
  if (!fm.category) return { valid: false, reason: 'Missing category field' };
  if (!DEFAULT_VALID_CATEGORIES.includes(fm.category.toUpperCase())) {
    return { valid: false, reason: `Invalid category: ${fm.category}` };
  }
  if (!fm.source) return { valid: false, reason: 'Missing source field' };
  if (!fm.confidence) return { valid: false, reason: 'Missing confidence field' };
  if (!DEFAULT_VALID_CONFIDENCE.includes(fm.confidence.toLowerCase())) {
    return { valid: false, reason: `Invalid confidence: ${fm.confidence}` };
  }
  if (!fm.timestamp) return { valid: false, reason: 'Missing timestamp field' };
  return { valid: true };
}

// ─── factory ──────────────────────────────────────────────────────────────────

/** Create and return a finding store. Directories are created lazily on first use. */
export function createFindingStore(opts: FindingStoreOptions): FindingStoreHandle {
  const {
    stagingDir,
    findingsDir,
    quarantineDir,
    validate = defaultValidator,
    log = (msg: string) => console.error(`[finding-store] ${msg}`),
  } = opts;

  function ensureDirs() {
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.mkdirSync(findingsDir, { recursive: true });
    fs.mkdirSync(quarantineDir, { recursive: true });
  }

  return {
    async flush() {
      ensureDirs();
      let promoted = 0;
      let quarantined = 0;

      const files = fs.readdirSync(stagingDir).filter(f => f.endsWith('.md'));
      for (const file of files) {
        const src = path.join(stagingDir, file);
        const content = fs.readFileSync(src, 'utf8');
        const result = validate(content);

        if (result.valid) {
          const dest = path.join(findingsDir, file);
          fs.renameSync(src, dest);
          log(`promoted ${file} to findings/`);
          promoted++;
        } else {
          const dest = path.join(quarantineDir, file);
          const reasonFile = path.join(quarantineDir, `${file}.reason.txt`);
          fs.renameSync(src, dest);
          fs.writeFileSync(reasonFile, result.reason ?? 'validation failed', 'utf8');
          log(`quarantined ${file}: ${result.reason}`);
          quarantined++;
        }
      }

      if (promoted + quarantined > 0) {
        log(`processed ${promoted + quarantined} findings (${promoted} promoted, ${quarantined} quarantined)`);
      }

      return { promoted, quarantined };
    },

    write(options) {
      ensureDirs();
      const { slug, datestamp = true, frontmatter, body } = options;
      const cleanSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
      const datePrefix = datestamp ? new Date().toISOString().split('T')[0] + '-' : '';
      const filename = `${datePrefix}${cleanSlug}.md`;
      const dest = path.join(stagingDir, filename);

      const ts = frontmatter.timestamp ?? new Date().toISOString();
      const lines = ['---'];
      for (const [k, v] of Object.entries({ ...frontmatter, timestamp: ts })) {
        if (v !== undefined) lines.push(`${k}: ${v}`);
      }
      lines.push('---', '', body);

      fs.writeFileSync(dest, lines.join('\n'), 'utf8');
      log(`wrote finding: ${filename}`);
      return filename;
    },
  };
}
