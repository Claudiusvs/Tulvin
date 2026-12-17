/**
 * MCP v2 — annotation coverage test.
 *
 * Verifies that EVERY tool registered by registerAllTools() has an entry in
 * TOOL_ANNOTATIONS, so the autoAnnotate proxy will inject title + annotations
 * for each one. A missing entry means that tool will be served without
 * annotations — Claude Code's tool chooser shows it untitled and the client
 * cannot apply hint-based optimisations.
 *
 * Run: bun test packages/connectome/__tests__/mcp.annotations.test.ts
 */

import { describe, expect, test } from 'bun:test';
import { McpServer } from '@modelcontextprotocol/server';
import type { Connectome } from '../engram';
import { registerAllTools } from '../mcp/tools';
import { TOOL_ANNOTATIONS } from '../mcp/tool-annotations';
import { createSetupToolProvider } from '../mcp/setup-tools';

// ─── Annotation coverage ─────────────────────────────────────────────────────

describe('TOOL_ANNOTATIONS coverage', () => {
  test('every tool registered by registerAllTools() has a TOOL_ANNOTATIONS entry', () => {
    // Intercept registerTool calls without opening Kuzu / SQLite.
    const registeredNames: string[] = [];
    const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
      get(target, prop, receiver) {
        if (prop === 'registerTool') {
          return (name: string) => {
            registeredNames.push(name);
            return { enable() {}, disable() {}, remove() {}, update() {}, enabled: false };
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as McpServer;

    // fakeConnectome satisfies the type; callbacks never execute during registration.
    registerAllTools(mockServer, {} as Connectome);

    const missing = registeredNames.filter((name) => !TOOL_ANNOTATIONS[name]);
    expect(missing).toEqual([]);
    // Sanity: at least 60 tools registered
    expect(registeredNames.length).toBeGreaterThanOrEqual(60);
  });

  test('every tool the setup provider registers (CONNECTOME_SETUP_TOOLS=on) has a TOOL_ANNOTATIONS entry', () => {
    const registeredNames: string[] = [];
    const mockServer = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
      get(target, prop, receiver) {
        if (prop === 'registerTool') return (name: string) => { registeredNames.push(name); };
        if (prop === 'registerPrompt') return () => {};
        return Reflect.get(target, prop, receiver);
      },
    }) as McpServer;
    createSetupToolProvider({ mcpUrl: 'http://127.0.0.1:8766/mcp', tokenConfigured: true, somaConfigured: true })(mockServer, {} as Connectome);
    expect(registeredNames).toEqual(['setup_status']);
    expect(registeredNames.filter((name) => !TOOL_ANNOTATIONS[name])).toEqual([]);
  });

  test('TOOL_ANNOTATIONS table has at least 69 entries (65 connectome + 2 identity + 1 probe + extras)', () => {
    expect(Object.keys(TOOL_ANNOTATIONS).length).toBeGreaterThanOrEqual(69);
  });

  test('every entry in TOOL_ANNOTATIONS has a complete annotations object (all 4 hints)', () => {
    const incomplete: string[] = [];
    for (const [name, entry] of Object.entries(TOOL_ANNOTATIONS)) {
      const a = entry.annotations;
      if (
        typeof a.readOnlyHint !== 'boolean' ||
        typeof a.destructiveHint !== 'boolean' ||
        typeof a.idempotentHint !== 'boolean' ||
        typeof a.openWorldHint !== 'boolean'
      ) {
        incomplete.push(name);
      }
    }
    expect(incomplete).toEqual([]);
  });

  test('destructive tools have _meta["anthropic/requiresUserInteraction"]: true', () => {
    const knownDestructive = [
      'connectome_purge_extraction_run',
      'connectome_working_prune',
    ];
    for (const name of knownDestructive) {
      const entry = TOOL_ANNOTATIONS[name];
      expect(entry).toBeDefined();
      expect(entry.annotations.destructiveHint).toBe(true);
      expect(entry._meta?.['anthropic/requiresUserInteraction']).toBe(true);
    }
  });

  test('read-only tools have readOnlyHint: true', () => {
    const knownReadOnly = [
      'connectome_semantic_search',
      'connectome_episodic_search',
      'connectome_status',
      'connectome_stats',
      'connectome_retrieve',
      'load_identity',
    ];
    for (const name of knownReadOnly) {
      const entry = TOOL_ANNOTATIONS[name];
      expect(entry).toBeDefined();
      expect(entry.annotations.readOnlyHint).toBe(true);
    }
  });
});
