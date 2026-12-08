/**
 * env-loader.ts — idempotent .env file loader.
 *
 * Many deployment environments (launchd on macOS, systemd units, container
 * entrypoints) do not source shell environment files. This utility reads a
 * KEY=VALUE file and applies variables to process.env, optionally skipping
 * keys that are already set.
 *
 * Usage:
 * ```ts
 * loadEnvFile('/etc/myapp/.env');
 * // or, allowing env to override the file:
 * loadEnvFile('/etc/myapp/.env', { overwrite: false });
 * ```
 *
 * Format: each non-blank, non-comment line must be `KEY=VALUE`.
 * Surrounding single or double quotes are stripped from values.
 * Lines without an `=` are silently skipped.
 */

import * as fs from 'node:fs';

export interface LoadEnvFileOptions {
  /**
   * Whether existing process.env variables should be overwritten by values
   * from the file. Defaults to false (env wins over file — idempotent).
   */
  overwrite?: boolean;
  /**
   * Log function for diagnostics. Receives the file path and an optional
   * warning message. Defaults to no-op (silent).
   */
  log?: (msg: string) => void;
}

/**
 * Load environment variables from a KEY=VALUE file into process.env.
 * Returns the number of variables applied (excluding skipped duplicates).
 */
export function loadEnvFile(filePath: string, opts: LoadEnvFileOptions = {}): number {
  const { overwrite = false, log = () => { /* noop */ } } = opts;

  if (!fs.existsSync(filePath)) {
    log(`WARN: ${filePath} not found — relying on inherited env`);
    return 0;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  let applied = 0;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;

    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();

    // Strip surrounding quotes
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }

    if (!overwrite && key in process.env) continue;
    process.env[key] = val;
    applied++;
  }

  log(`loaded ${applied} variable(s) from ${filePath}`);
  return applied;
}
