/**
 * `cortex_manage_*` cores: the logic behind `cortex_manage_collections`,
 * `cortex_manage_tags` and `cortex_manage_notes`. Each reads or writes Zotero
 * through the `ZoteroWebClient`. Every error, including Zotero being
 * unreachable, is returned as `{ ok: false, error }` rather than thrown, so
 * the MCP tool always answers.
 */

import { ZoteroWebClient, ZoteroUnreachableError } from '../clients/zotero-web-client';

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

function fail(e: unknown): { ok: false; error: string } {
  if (e instanceof ZoteroUnreachableError) return { ok: false, error: e.message };
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

// ─── collections ─────────────────────────────────────────────────────────────

export interface ManageCollectionsParams {
  op: 'list' | 'create';
  name?: string;
  parentKey?: string;
}

export async function manageCollectionsCore(
  client: ZoteroWebClient,
  params: ManageCollectionsParams,
): Promise<Result<{ op: string; collections?: unknown[]; created?: { key: string } }>> {
  try {
    if (params.op === 'list') {
      return { ok: true, op: 'list', collections: await client.listCollections() };
    }
    if (params.op === 'create') {
      if (!params.name) return { ok: false, error: 'create requires `name`' };
      return {
        ok: true,
        op: 'create',
        created: await client.createCollection(params.name, params.parentKey),
      };
    }
    return { ok: false, error: `unknown op: ${params.op}` };
  } catch (e) {
    return fail(e);
  }
}

// ─── tags ────────────────────────────────────────────────────────────────────

export interface ManageTagsParams {
  op: 'list' | 'add';
  itemKey?: string;
  tags?: string[];
}

export async function manageTagsCore(
  client: ZoteroWebClient,
  params: ManageTagsParams,
): Promise<Result<{ op: string; tags?: string[]; added?: string[]; itemKey?: string }>> {
  try {
    if (params.op === 'list') {
      return { ok: true, op: 'list', tags: await client.listTags() };
    }
    if (params.op === 'add') {
      if (!params.itemKey || !params.tags?.length) {
        return { ok: false, error: 'add requires `itemKey` and a non-empty `tags`' };
      }
      await client.addTagsToItem(params.itemKey, params.tags);
      return { ok: true, op: 'add', itemKey: params.itemKey, added: params.tags };
    }
    return { ok: false, error: `unknown op: ${params.op}` };
  } catch (e) {
    return fail(e);
  }
}

// ─── notes ───────────────────────────────────────────────────────────────────

export interface ManageNotesParams {
  op: 'list' | 'add';
  itemKey?: string;
  note?: string;
}

export async function manageNotesCore(
  client: ZoteroWebClient,
  params: ManageNotesParams,
): Promise<Result<{ op: string; notes?: unknown[]; created?: { key: string }; itemKey?: string }>> {
  try {
    if (!params.itemKey) return { ok: false, error: `${params.op} requires \`itemKey\`` };
    if (params.op === 'list') {
      return {
        ok: true,
        op: 'list',
        itemKey: params.itemKey,
        notes: await client.listChildNotes(params.itemKey),
      };
    }
    if (params.op === 'add') {
      if (!params.note) return { ok: false, error: 'add requires `note` (HTML or text)' };
      return {
        ok: true,
        op: 'add',
        itemKey: params.itemKey,
        created: await client.createNote(params.itemKey, params.note),
      };
    }
    return { ok: false, error: `unknown op: ${params.op}` };
  } catch (e) {
    return fail(e);
  }
}
