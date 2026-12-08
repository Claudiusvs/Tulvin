/**
 * Code-graph configuration, read from the environment by the server entry
 * point and passed explicitly everywhere else (so tests never depend on env).
 *
 *   CONNECTOME_CODE_REPOS       comma-separated repos to index: `/path` or `id=/path`
 *                               (the id defaults to the folder name)
 *   CONNECTOME_CODE_LANGS       comma-separated file extensions to ingest
 *   CONNECTOME_CODE_CROSS_LINK  "on" to link symbols to related engrams after each ingest
 */

import { basename, resolve, relative, isAbsolute } from 'node:path';

/** A repository the code graph may read. */
export interface CodeRepo {
  /** Stable id stored on every node of the repo (`CodeRepo.id` is `repo:<id>`). */
  id: string;
  /** Absolute path to the repository root. */
  root: string;
}

export interface CodeGraphConfig {
  /**
   * The repositories the MCP tools may ingest. Tools refuse any other path,
   * so a client of the server cannot make it read arbitrary folders.
   */
  repos: CodeRepo[];
  /** File extensions (lowercase, no dot) to ingest. */
  langs: string[];
  /** Run the engram cross-link pass after `code_ingest_changed` unless the call says otherwise. */
  crossLink: boolean;
}

export const DEFAULT_LANGS: readonly string[] = ['ts', 'tsx', 'js', 'py', 'r', 'qmd', 'rmd'];

/** Parse `CONNECTOME_CODE_REPOS`: `/a/repo,other=/b/repo` → two repos. */
export function parseCodeRepos(spec: string | undefined): CodeRepo[] {
  if (!spec) return [];
  const repos: CodeRepo[] = [];
  for (const raw of spec.split(',')) {
    const entry = raw.trim();
    if (!entry) continue;
    const eq = entry.indexOf('=');
    const root = resolve(eq > 0 ? entry.slice(eq + 1).trim() : entry);
    const id = eq > 0 ? entry.slice(0, eq).trim() : basename(root);
    if (repos.some((r) => r.id === id)) {
      throw new Error(`CONNECTOME_CODE_REPOS: repo id "${id}" is listed twice; give one of them an explicit id=`);
    }
    repos.push({ id, root });
  }
  return repos;
}

/** Build the config from environment variables. */
export function codeGraphConfigFromEnv(env: Record<string, string | undefined> = process.env): CodeGraphConfig {
  const langs = (env.CONNECTOME_CODE_LANGS ?? '')
    .split(',')
    .map((l) => l.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean);
  return {
    repos: parseCodeRepos(env.CONNECTOME_CODE_REPOS),
    langs: langs.length > 0 ? langs : [...DEFAULT_LANGS],
    crossLink: env.CONNECTOME_CODE_CROSS_LINK === 'on',
  };
}

/**
 * Pick the configured repo a tool call refers to, by id or by root path.
 * With exactly one repo configured, it is the default.
 */
export function resolveRepo(
  repos: readonly CodeRepo[],
  hint: { repo_id?: string; repo_root?: string },
): CodeRepo | { error: string } {
  if (repos.length === 0) {
    return { error: 'no repositories configured; set CONNECTOME_CODE_REPOS' };
  }
  if (hint.repo_id) {
    const byId = repos.find((r) => r.id === hint.repo_id);
    if (!byId) return { error: `repo_id "${hint.repo_id}" is not in CONNECTOME_CODE_REPOS` };
    if (hint.repo_root && resolve(hint.repo_root) !== byId.root) {
      return { error: `repo_root does not match the configured root of "${byId.id}"` };
    }
    return byId;
  }
  if (hint.repo_root) {
    const root = resolve(hint.repo_root);
    const byRoot = repos.find((r) => r.root === root);
    return byRoot ?? { error: 'repo_root is not in CONNECTOME_CODE_REPOS' };
  }
  if (repos.length === 1) return repos[0];
  return { error: `several repositories are configured; pass repo_id (one of: ${repos.map((r) => r.id).join(', ')})` };
}

/** True when `path` (absolute, or relative to `root`) lies inside `root`. */
export function isInside(root: string, path: string): boolean {
  const abs = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
