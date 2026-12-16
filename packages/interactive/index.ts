/**
 * @tulvin/interactive — a generic interactive (chat) harness.
 *
 * - `loadInteractiveConfig()` — config from file + environment
 * - `loadRoster()`, `routeMessage()`, `orchestratorSeat()`, `loadWorkspaceManifest()`
 * - `createSessionStore()` — per-conversation session ids and transcripts
 * - `triageMessage()`, `parseTriage()`, `looksLikeLiveStateQuestion()` — optional fast path
 * - `nextBand()` — model-band hysteresis
 * - `claudeAgentSdkRunner()` — default agent runtime (Claude Agent SDK, optional dependency)
 * - `createInteractiveHarness()` — wires it together
 * - `ChatAdapter`, `chunkText()`, `stdioAdapter()` — chat bridge seam (Discord: TODO)
 */

export * from './config.js';
export * from './roster.js';
export * from './session-store.js';
export * from './triage-gate.js';
export * from './triage.js';
export * from './bands.js';
export * from './runner.js';
export * from './harness.js';
export * from './chat/adapter.js';
export { stdioAdapter, type StdioAdapterOptions } from './chat/stdio-adapter.js';
