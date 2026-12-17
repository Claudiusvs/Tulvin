import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const DAY_MS = 24 * 60 * 60 * 1000;

export function readOr(p: string | undefined): string {
  if (!p) return '';
  try {
    return readFileSync(p, 'utf-8');
  } catch {
    return '';
  }
}

export function mdFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort();
  } catch {
    return [];
  }
}

export function recentFiles(dir: string, since: number): { name: string; path: string; mtime: number }[] {
  return mdFiles(dir)
    .map((name) => {
      const path = join(dir, name);
      try {
        return { name, path, mtime: statSync(path).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x): x is { name: string; path: string; mtime: number } => !!x && x.mtime >= since)
    .sort((a, b) => b.mtime - a.mtime);
}

export function slug(s: string, max = 60): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max) || 'item';
}

/** `status:` from a file's front matter ('pending' when absent). */
export function statusOf(text: string): string {
  const fm = text.startsWith('---') ? text.slice(3, text.indexOf('\n---', 3)) : '';
  return fm.match(/^status:\s*(\S+)/m)?.[1] ?? 'pending';
}

export function exists(p: string): boolean {
  return existsSync(p);
}
