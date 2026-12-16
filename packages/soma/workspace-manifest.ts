/**
 * Workspace manifests: load and validate `workspace.yaml`.
 *
 * A workspace is one self-contained, themeable unit: its own vault folder,
 * its own interactive and autonomous harness settings, its own Round Table
 * roster and a theme (labels, voice, emoji). Connectome memory and the Soma
 * are shared; every memory a workspace writes carries its namespace.
 *
 * This module only reads and checks files. It never writes, so callers (the
 * `workspace` skill, the setup wizard, harness start-up) decide what to do
 * with the result.
 *
 * Template and presets: templates/workspace/. Guide: docs/workspaces.md.
 *
 * CLI: `bun packages/soma/workspace-manifest.ts <workspace.yaml>` prints the
 * resolved manifest, or the errors, and exits non-zero on errors.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';

export const WORKSPACE_SCHEMA_VERSION = 1;
export const THEME_SCHEMA_VERSION = 1;

/** Built-in theme presets shipped in templates/workspace/themes/. */
export const THEME_PRESETS = ['neutral', 'workshop', 'observatory'] as const;

/** The pack every workspace has, listed or not. */
export const CORE_PACK = 'core';

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const HHMM_RANGE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

const slug = (what: string) =>
  z.string().regex(SLUG, `${what} must be lowercase letters, digits and hyphens (1-64 chars)`);

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const WorkspaceSchema = z
  .object({
    schema: z.literal(WORKSPACE_SCHEMA_VERSION),
    id: slug('id'),
    name: z.string().trim().min(1, 'name is required'),
    description: z.string().optional(),
    vault: z
      .object({
        path: z.string().trim().min(1, 'vault.path is required'),
        layout: z.enum(['para-zettelkasten', 'custom']).default('para-zettelkasten'),
      })
      .strict(),
    theme: z.string().trim().min(1).default('neutral'),
    roster: z.string().trim().min(1).optional(),
    memory: z
      .object({
        namespace: slug('memory.namespace').optional(),
        recall_across_workspaces: z.boolean().default(true),
      })
      .strict()
      .default({ recall_across_workspaces: true }),
    harness: z
      .object({
        interactive: z
          .object({
            enabled: z.boolean().default(true),
            orchestrator_seat: slug('harness.interactive.orchestrator_seat').optional(),
          })
          .strict()
          .default({ enabled: true }),
        autonomous: z
          .object({
            enabled: z.boolean().default(false),
            timezone: z
              .string()
              .default('UTC')
              .refine(validTimezone, 'harness.autonomous.timezone must be an IANA time zone'),
            quiet_hours: z
              .string()
              .regex(HHMM_RANGE, 'harness.autonomous.quiet_hours must look like 22:00-07:00')
              .optional(),
            stations: z.array(slug('station name')).default([]),
          })
          .strict()
          .default({ enabled: false, timezone: 'UTC', stations: [] }),
      })
      .strict()
      .default({
        interactive: { enabled: true },
        autonomous: { enabled: false, timezone: 'UTC', stations: [] },
      }),
    packs: z.array(slug('pack name')).default([CORE_PACK]),
  })
  .strict();

const ThemeSchema = z
  .object({
    schema: z.literal(THEME_SCHEMA_VERSION),
    id: slug('theme id'),
    name: z.string().trim().min(1),
    description: z.string().optional(),
    labels: z
      .object({
        workspace: z.string().min(1),
        interactive: z.string().min(1),
        autonomous: z.string().min(1),
        orchestrator: z.string().min(1),
        vault: z.string().min(1),
      })
      .strict(),
    voice: z
      .object({
        tone: z.string().min(1),
        address_user_as: z.string().default(''),
      })
      .strict(),
    emoji: z
      .object({
        enabled: z.boolean().default(false),
        marks: z.record(z.string(), z.string()).default({}),
      })
      .strict()
      .default({ enabled: false, marks: {} }),
    seat_names: z.record(z.string(), z.array(z.string().min(1))).default({}),
  })
  .strict();

export type Theme = z.infer<typeof ThemeSchema>;

type RawManifest = z.infer<typeof WorkspaceSchema>;

/** A validated manifest with paths resolved and defaults filled in. */
export interface WorkspaceManifest extends Omit<RawManifest, 'memory' | 'packs'> {
  memory: RawManifest['memory'] & { namespace: string };
  /** Always contains `core`, first, with no duplicates. */
  packs: string[];
  /** Absolute vault path. */
  vault: RawManifest['vault'];
  /** Absolute roster path, when one is set. */
  roster?: string;
  /** Absolute path of the manifest file, when loaded from disk. */
  source?: string;
}

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
  warnings: string[];
}

export interface ResolveOptions {
  /** Folder that relative paths are read from. Default: process.cwd(). */
  baseDir?: string;
  /** Home folder for `~`. Default: os.homedir(). */
  home?: string;
  /**
   * The Tulvin repository root. A vault or roster inside it is an error:
   * personal data never lives in the repository. Default: this repo.
   */
  repoRoot?: string | null;
}

export interface LoadOptions extends ResolveOptions {
  /** Folder of theme presets. Default: templates/workspace/themes/ in this repo. */
  themesDir?: string;
}

const REPO_ROOT = resolve(import.meta.dir, '..', '..');
const DEFAULT_THEMES_DIR = join(REPO_ROOT, 'templates', 'workspace', 'themes');

/** Expand `~` and resolve relative to `baseDir`. */
export function resolvePath(p: string, baseDir: string, home = homedir()): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return join(home, p.slice(2));
  return isAbsolute(p) ? resolve(p) : resolve(baseDir, p);
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** True when `child` is `parent` or inside it. */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(realOrSelf(parent), realOrSelf(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function zodErrors(err: z.ZodError): string[] {
  return err.issues.map((i) => {
    const at = i.path.length ? i.path.join('.') : '(root)';
    return `${at}: ${i.message}`;
  });
}

/** Parse YAML text into a plain value; throws with a readable message. */
export function parseYaml(text: string): unknown {
  return Bun.YAML.parse(text);
}

/**
 * Validate a parsed manifest object. Resolves paths and fills defaults, but
 * does not touch the disk beyond resolving symlinks for the repo check.
 */
export function validateWorkspaceManifest(
  input: unknown,
  opts: ResolveOptions = {},
): ValidationResult<WorkspaceManifest> {
  const warnings: string[] = [];
  const parsed = WorkspaceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error), warnings };

  const raw = parsed.data;
  const baseDir = opts.baseDir ?? process.cwd();
  const home = opts.home ?? homedir();
  const repoRoot = opts.repoRoot === undefined ? REPO_ROOT : opts.repoRoot;
  const errors: string[] = [];

  const vaultPath = resolvePath(raw.vault.path, baseDir, home);
  const rosterPath = raw.roster ? resolvePath(raw.roster, baseDir, home) : undefined;

  if (repoRoot) {
    if (isInside(vaultPath, repoRoot)) {
      errors.push('vault.path: must not be inside the Tulvin repository; keep your vault in your own folders');
    }
    if (rosterPath && isInside(rosterPath, repoRoot)) {
      errors.push('roster: must not be inside the Tulvin repository; keep your roster in your own folders');
    }
  }

  const packs = [CORE_PACK, ...raw.packs.filter((p) => p !== CORE_PACK)];
  const deduped = Array.from(new Set(packs));
  if (deduped.length !== packs.length) warnings.push('packs: duplicate entries were removed');
  if (!raw.packs.includes(CORE_PACK)) warnings.push('packs: `core` is always on and was added');

  const auto = raw.harness.autonomous;
  if (auto.enabled && auto.stations.length === 0) {
    warnings.push('harness.autonomous: enabled but no stations are listed, so nothing will run');
  }
  if (raw.harness.interactive.orchestrator_seat && !rosterPath) {
    warnings.push('harness.interactive.orchestrator_seat: set, but no roster is given');
  }

  if (errors.length) return { ok: false, errors, warnings };

  return {
    ok: true,
    errors: [],
    warnings,
    value: {
      ...raw,
      vault: { ...raw.vault, path: vaultPath },
      roster: rosterPath,
      memory: { ...raw.memory, namespace: raw.memory.namespace ?? raw.id },
      packs: deduped,
    },
  };
}

/** Validate a parsed theme object. */
export function validateTheme(input: unknown): ValidationResult<Theme> {
  const parsed = ThemeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: zodErrors(parsed.error), warnings: [] };
  const warnings: string[] = [];
  const t = parsed.data;
  if (!t.emoji.enabled && Object.keys(t.emoji.marks).length) {
    warnings.push('emoji.marks: set, but emoji.enabled is false, so they are not shown');
  }
  return { ok: true, value: t, errors: [], warnings };
}

/**
 * Load a theme by preset name or by file path. A bare name such as `neutral`
 * is looked up in `themesDir`; anything with a slash or a .yaml suffix is a
 * path, resolved like other manifest paths.
 */
export function loadTheme(ref: string, opts: LoadOptions = {}): ValidationResult<Theme> {
  const isPath = ref.includes('/') || ref.endsWith('.yaml') || ref.endsWith('.yml') || ref.startsWith('~');
  const file = isPath
    ? resolvePath(ref, opts.baseDir ?? process.cwd(), opts.home)
    : join(opts.themesDir ?? DEFAULT_THEMES_DIR, `${ref}.yaml`);
  if (!existsSync(file)) {
    const hint = isPath ? '' : ` (presets: ${THEME_PRESETS.join(', ')})`;
    return { ok: false, errors: [`theme: not found: ${file}${hint}`], warnings: [] };
  }
  let data: unknown;
  try {
    data = parseYaml(readFileSync(file, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`theme: ${file}: invalid YAML: ${(e as Error).message}`], warnings: [] };
  }
  const r = validateTheme(data);
  return {
    ...r,
    errors: r.errors.map((e) => `theme (${file}): ${e}`),
  };
}

export interface LoadedWorkspace {
  manifest: WorkspaceManifest;
  theme: Theme;
}

/**
 * Read, parse and validate a workspace.yaml and its theme. Relative paths are
 * read from the manifest's own folder.
 */
export function loadWorkspaceManifest(
  file: string,
  opts: LoadOptions = {},
): ValidationResult<LoadedWorkspace> {
  const abs = resolvePath(file, process.cwd(), opts.home);
  if (!existsSync(abs)) return { ok: false, errors: [`not found: ${abs}`], warnings: [] };

  let data: unknown;
  try {
    data = parseYaml(readFileSync(abs, 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`${abs}: invalid YAML: ${(e as Error).message}`], warnings: [] };
  }

  const baseDir = dirname(abs);
  const m = validateWorkspaceManifest(data, { ...opts, baseDir });
  if (!m.ok || !m.value) return { ok: false, errors: m.errors, warnings: m.warnings };

  const t = loadTheme(m.value.theme, { ...opts, baseDir });
  const warnings = [...m.warnings, ...t.warnings];
  if (!t.ok || !t.value) return { ok: false, errors: t.errors, warnings };

  if (m.value.roster && !existsSync(m.value.roster)) {
    warnings.push(`roster: file does not exist yet: ${m.value.roster}`);
  }
  if (!existsSync(m.value.vault.path)) {
    warnings.push(`vault.path: folder does not exist yet: ${m.value.vault.path}`);
  }

  return {
    ok: true,
    errors: [],
    warnings,
    value: { manifest: { ...m.value, source: abs }, theme: t.value },
  };
}

/**
 * Tags a workspace adds to every memory it writes. Connectome engrams carry
 * `namespace` directly; the tag lets tag-only filters and exports see it too.
 */
export function workspaceMemoryScope(m: Pick<WorkspaceManifest, 'memory' | 'id'>): {
  namespace: string;
  tags: string[];
} {
  return { namespace: m.memory.namespace, tags: [`workspace:${m.id}`] };
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: bun packages/soma/workspace-manifest.ts <workspace.yaml>');
    process.exit(2);
  }
  const r = loadWorkspaceManifest(file);
  for (const w of r.warnings) console.error(`warning: ${w}`);
  if (!r.ok) {
    for (const e of r.errors) console.error(`error: ${e}`);
    process.exit(1);
  }
  console.log(JSON.stringify(r.value, null, 2));
}
