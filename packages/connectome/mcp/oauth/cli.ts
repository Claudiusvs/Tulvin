#!/usr/bin/env bun
/**
 * Administer the public listener's authorization server. Run where the OAuth
 * database lives (on the server, or inside its container), with the same
 * environment as Connectome.
 *
 *   bun packages/connectome/mcp/oauth/cli.ts enroll <subject>     one-time passkey link (15 min)
 *   bun packages/connectome/mcp/oauth/cli.ts passkeys             list enrolled passkeys
 *   bun packages/connectome/mcp/oauth/cli.ts remove-passkey <id>  remove one
 *   bun packages/connectome/mcp/oauth/cli.ts rename-passkey <id> <label>  relabel one
 *   bun packages/connectome/mcp/oauth/cli.ts grants               live grants (one per client sign-in)
 *   bun packages/connectome/mcp/oauth/cli.ts revoke <family|subject>  end a grant, or every grant of a subject
 *   bun packages/connectome/mcp/oauth/cli.ts clients              registered and cached clients
 */

import { oauthConfigFromEnv } from './config';
import { OAuthStore } from './store';

const config = oauthConfigFromEnv();
if (!config) {
  console.error('CONNECTOME_OAUTH_ENABLED is not "on" in this environment.');
  process.exit(2);
}
const store = new OAuthStore(config.dbPath);
const [cmd, arg] = process.argv.slice(2);
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '—');

switch (cmd) {
  case 'enroll': {
    if (!arg || !config.subjects.some((s) => s.id === arg)) {
      console.error(`Usage: enroll <subject>. Configured subjects: ${config.subjects.map((s) => s.id).join(', ')}`);
      process.exit(2);
    }
    const t = store.createEnrollment(arg);
    console.log(`Open within 15 minutes, on the device that should hold the passkey:\n\n  ${config.issuer}/oauth/enroll?t=${t}\n`);
    break;
  }
  case 'passkeys':
    for (const p of store.listPasskeys()) {
      console.log(`${p.id}  subject=${p.subject}  label=${p.label || '—'}  created=${iso(p.created_at)}  last_used=${iso(p.last_used)}`);
    }
    break;
  case 'remove-passkey':
    console.log(arg && store.removePasskey(arg) ? 'removed' : 'no such passkey');
    break;
  case 'rename-passkey': {
    const label = process.argv.slice(4).join(' ');
    if (!arg || !label) {
      console.error('Usage: rename-passkey <id> <label>');
      process.exit(2);
    }
    console.log(store.renamePasskey(arg, label) ? 'renamed' : 'no such passkey');
    break;
  }
  case 'grants':
    for (const g of store.listGrants()) {
      const c = store.getClient(g.client_id);
      console.log(`${g.family_id}  subject=${g.subject}  client=${c?.client_name ?? g.client_id}  scopes="${g.scopes}"  last=${iso(g.last_issued)}`);
    }
    break;
  case 'revoke': {
    if (!arg) {
      console.error('Usage: revoke <family_id|subject>');
      process.exit(2);
    }
    const n = arg.startsWith('fam_') ? store.revokeFamily(arg) : store.revokeSubject(arg);
    console.log(`revoked ${n} tokens`);
    break;
  }
  case 'clients':
    for (const c of store.db.prepare('SELECT client_id, kind, client_name, redirect_uris, created_at FROM clients ORDER BY created_at DESC').all() as any[]) {
      console.log(`${c.kind}  ${c.client_name}  ${c.client_id}  ${c.redirect_uris}  ${iso(c.created_at)}`);
    }
    break;
  default:
    console.error('Commands: enroll <subject> | passkeys | remove-passkey <id> | rename-passkey <id> <label> | grants | revoke <family|subject> | clients');
    process.exit(2);
}
store.close();
