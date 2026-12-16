/**
 * config.ts — configuration for the interactive harness.
 *
 * Sources, lowest to highest precedence:
 *   1. built-in defaults
 *   2. a config file (JSON or YAML), from `--config`, `TULVIN_INTERACTIVE_CONFIG`,
 *      or `~/.tulvin/interactive.yaml` when it exists
 *   3. environment variables (see ENV_KEYS below)
 *
 * Secrets are never read from the config file. The memory server token comes
 * from the environment only (`CONNECTOME_MCP_TOKEN`), so a config file can be
 * shared or committed to a private repo without leaking credentials.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** The three generic model bands the triage step can recommend. */
export type BandName = 'fast' | 'standard' | 'deep';

export interface InteractiveConfig {
  /** Path of the workspace manifest (optional). It may name the roster and Soma folder. */
  workspaceManifest?: string;
  /** Path of the Round Table roster (YAML or JSON). */
  roster: string;
  /** Default model for the orchestrator seat. */
  model: string;
  /** Model per band, used when triage recommends a band. */
  bands: Record<BandName, string>;
  /** Triage settings. Off by default: every message goes to the orchestrator. */
  triage: {
    enabled: boolean;
    /** Small, fast model used for the classifier call. */
    model: string;
  };
  /** Connectome MCP endpoint (the token-protected local listener). */
  memoryUrl: string;
  /** Working directory handed to the agent runtime (settings, agents, hooks live here). */
  cwd: string;
  /** Where session ids and transcripts are kept. */
  stateDir: string;
  /** Resume an agent session saved by an earlier process. Off by default; see README. */
  resumeAcrossRestarts: boolean;
  /** Chat user ids allowed to talk to the harness. Empty means everyone the adapter delivers. */
  allowedUserIds: string[];
}

/** Environment variables the harness reads, and the config key each one sets. */
export const ENV_KEYS = {
  TULVIN_WORKSPACE_MANIFEST: 'workspaceManifest',
  TULVIN_ROSTER: 'roster',
  TULVIN_INTERACTIVE_MODEL: 'model',
  TULVIN_TRIAGE: 'triage.enabled',
  TULVIN_TRIAGE_MODEL: 'triage.model',
  CONNECTOME_MCP_URL: 'memoryUrl',
  TULVIN_INTERACTIVE_CWD: 'cwd',
  TULVIN_INTERACTIVE_STATE_DIR: 'stateDir',
  TULVIN_INTERACTIVE_RESUME: 'resumeAcrossRestarts',
  TULVIN_ALLOWED_USER_IDS: 'allowedUserIds',
} as const;

export function defaultConfig(home: string = os.homedir()): InteractiveConfig {
  const base = path.join(home, '.tulvin');
  return {
    roster: path.join(base, 'round-table', 'roster.yaml'),
    model: 'opus',
    bands: { fast: 'sonnet', standard: 'opus', deep: 'opus' },
    triage: { enabled: false, model: 'haiku' },
    memoryUrl: 'http://localhost:8766/',
    cwd: path.join(base, 'interactive'),
    stateDir: path.join(base, 'interactive', 'state'),
    resumeAcrossRestarts: false,
    allowedUserIds: [],
  };
}

/** Parse a JSON or YAML file into a plain object. Throws on unreadable or non-object content. */
export function readStructuredFile(file: string): Record<string, unknown> {
  const raw = fs.readFileSync(file, 'utf8');
  const parsed: unknown = /\.json$/i.test(file) ? JSON.parse(raw) : Bun.YAML.parse(raw);
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file}: expected a mapping at the top level`);
  }
  return parsed as Record<string, unknown>;
}

function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

function toBool(v: string): boolean {
  return /^(1|true|on|yes)$/i.test(v.trim());
}

const SECRET_KEY_RE = /(token|secret|password|api[_-]?key)/i;

export interface LoadConfigOptions {
  /** Explicit config file. Missing explicit files are an error; the default file is optional. */
  file?: string;
  env?: Record<string, string | undefined>;
  home?: string;
}

export interface LoadedConfig {
  config: InteractiveConfig;
  /** The config file that was read, if any. */
  source?: string;
  /** Non-fatal notes, e.g. a secret-looking key that was ignored. */
  warnings: string[];
}

export function loadInteractiveConfig(opts: LoadConfigOptions = {}): LoadedConfig {
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const cfg = defaultConfig(home);
  const warnings: string[] = [];

  const explicit = opts.file ?? env.TULVIN_INTERACTIVE_CONFIG;
  const candidate = explicit ?? path.join(home, '.tulvin', 'interactive.yaml');
  let source: string | undefined;
  if (explicit && !fs.existsSync(expandHome(explicit, home))) {
    throw new Error(`config file not found: ${explicit}`);
  }
  const file = expandHome(candidate, home);
  if (fs.existsSync(file)) {
    source = file;
    const data = readStructuredFile(file);
    for (const key of Object.keys(data)) {
      if (SECRET_KEY_RE.test(key)) {
        warnings.push(`ignored "${key}" in ${file}: secrets are read from the environment only`);
        delete data[key];
      }
    }
    applyFileValues(cfg, data, warnings);
  }

  // Environment overrides.
  if (env.TULVIN_WORKSPACE_MANIFEST) cfg.workspaceManifest = env.TULVIN_WORKSPACE_MANIFEST;
  if (env.TULVIN_ROSTER) cfg.roster = env.TULVIN_ROSTER;
  if (env.TULVIN_INTERACTIVE_MODEL) cfg.model = env.TULVIN_INTERACTIVE_MODEL;
  if (env.TULVIN_TRIAGE) cfg.triage.enabled = toBool(env.TULVIN_TRIAGE);
  if (env.TULVIN_TRIAGE_MODEL) cfg.triage.model = env.TULVIN_TRIAGE_MODEL;
  if (env.CONNECTOME_MCP_URL) cfg.memoryUrl = env.CONNECTOME_MCP_URL;
  if (env.TULVIN_INTERACTIVE_CWD) cfg.cwd = env.TULVIN_INTERACTIVE_CWD;
  if (env.TULVIN_INTERACTIVE_STATE_DIR) cfg.stateDir = env.TULVIN_INTERACTIVE_STATE_DIR;
  if (env.TULVIN_INTERACTIVE_RESUME) cfg.resumeAcrossRestarts = toBool(env.TULVIN_INTERACTIVE_RESUME);
  if (env.TULVIN_ALLOWED_USER_IDS) {
    cfg.allowedUserIds = env.TULVIN_ALLOWED_USER_IDS.split(',').map((s) => s.trim()).filter(Boolean);
  }

  // Paths may use ~ in either source.
  cfg.roster = expandHome(cfg.roster, home);
  cfg.cwd = expandHome(cfg.cwd, home);
  cfg.stateDir = expandHome(cfg.stateDir, home);
  if (cfg.workspaceManifest) cfg.workspaceManifest = expandHome(cfg.workspaceManifest, home);

  return { config: cfg, source, warnings };
}

function applyFileValues(cfg: InteractiveConfig, data: Record<string, unknown>, warnings: string[]): void {
  const str = (k: string): string | undefined => (typeof data[k] === 'string' ? (data[k] as string) : undefined);
  if (str('workspaceManifest')) cfg.workspaceManifest = str('workspaceManifest');
  if (str('roster')) cfg.roster = str('roster')!;
  if (str('model')) cfg.model = str('model')!;
  if (str('memoryUrl')) cfg.memoryUrl = str('memoryUrl')!;
  if (str('cwd')) cfg.cwd = str('cwd')!;
  if (str('stateDir')) cfg.stateDir = str('stateDir')!;
  if (typeof data.resumeAcrossRestarts === 'boolean') cfg.resumeAcrossRestarts = data.resumeAcrossRestarts;
  if (Array.isArray(data.allowedUserIds)) cfg.allowedUserIds = data.allowedUserIds.map(String);
  const bands = data.bands;
  if (bands && typeof bands === 'object') {
    for (const b of ['fast', 'standard', 'deep'] as const) {
      const v = (bands as Record<string, unknown>)[b];
      if (typeof v === 'string') cfg.bands[b] = v;
    }
  }
  const triage = data.triage;
  if (triage && typeof triage === 'object') {
    const t = triage as Record<string, unknown>;
    if (typeof t.enabled === 'boolean') cfg.triage.enabled = t.enabled;
    if (typeof t.model === 'string') cfg.triage.model = t.model;
  }
  const known = new Set(['workspaceManifest', 'roster', 'model', 'memoryUrl', 'cwd', 'stateDir',
    'resumeAcrossRestarts', 'allowedUserIds', 'bands', 'triage']);
  for (const k of Object.keys(data)) {
    if (!known.has(k)) warnings.push(`unknown config key "${k}" ignored`);
  }
}
