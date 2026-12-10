/**
 * The authorization server's two browser pages: sign-in + consent, and passkey
 * enrollment. Plain server-rendered HTML with one small inline script each,
 * locked down by a nonce-based Content-Security-Policy, no third-party assets,
 * and no framing (frame-ancestors 'none' guards the consent button against
 * clickjacking).
 */

import { randomBytes } from 'node:crypto';
import { SCOPE_DESCRIPTIONS, type Scope } from './scopes';

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function page(title: string, body: string, script = ''): Response {
  const nonce = randomBytes(16).toString('base64');
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--fg:#1a1a1a;--muted:#666;--bg:#fafaf7;--card:#fff;--line:#e3e1da;--accent:#2f5d50}
@media (prefers-color-scheme:dark){:root{--fg:#ececec;--muted:#9a9a9a;--bg:#161616;--card:#202020;--line:#333;--accent:#7fb8a6}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
main{background:var(--card);border:1px solid var(--line);border-radius:14px;max-width:440px;width:100%;padding:28px}
h1{font-size:1.25rem;margin:0 0 4px}p{margin:8px 0}.muted{color:var(--muted);font-size:.9rem}
ul{list-style:none;padding:0;margin:16px 0}li{padding:8px 0;border-top:1px solid var(--line)}li:last-child{border-bottom:1px solid var(--line)}
label{display:flex;gap:10px;align-items:flex-start;cursor:pointer}input[type=checkbox]{margin-top:4px}
code{font-size:.85rem;word-break:break-all}
.row{display:flex;gap:10px;margin-top:20px}button{flex:1;font:inherit;padding:12px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:disabled{opacity:.5;cursor:default}
#label{width:100%;padding:10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;font:inherit}
#msg{min-height:1.5em;margin-top:12px;font-size:.9rem}
</style></head><body><main>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

export function errorPage(title: string, message: string, status = 400): Response {
  const r = page(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p><p class="muted">You can close this window.</p>`);
  return new Response(r.body, { status, headers: r.headers });
}

// Shared browser helpers: base64url <-> ArrayBuffer and credential → JSON.
const B64 = `
const b2a=(b)=>{const s=String.fromCharCode(...new Uint8Array(b));return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')};
const a2b=(s)=>{s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';const r=atob(s);const u=new Uint8Array(r.length);for(let i=0;i<r.length;i++)u[i]=r.charCodeAt(i);return u.buffer};
const msg=(t)=>{document.getElementById('msg').textContent=t};
const post=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error_description||j.error||('HTTP '+r.status));return j};
`;

export function consentPage(p: {
  serviceName: string;
  flowId: string;
  clientName: string;
  clientId: string;
  redirectHost: string;
  scopes: Scope[];
  hasPasskeys: boolean;
}): Response {
  const items = p.scopes
    .map(
      (s) =>
        `<li><label><input type="checkbox" name="scope" value="${esc(s)}" checked><span><b>${esc(s)}</b><br><span class="muted">${esc(SCOPE_DESCRIPTIONS[s])}</span></span></label></li>`,
    )
    .join('');
  const body = `<h1>Connect ${esc(p.clientName)}</h1>
<p class="muted">to ${esc(p.serviceName)}. After you approve, you return to <b>${esc(p.redirectHost)}</b>.</p>
<p class="muted">Client: <code>${esc(p.clientId)}</code></p>
<ul>${items}</ul>
${p.hasPasskeys ? '' : '<p><b>No passkey is enrolled yet.</b> Create an enrollment link first (see the README).</p>'}
<div class="row"><button id="deny">Deny</button><button id="allow" class="primary"${p.hasPasskeys ? '' : ' disabled'}>Sign in with passkey</button></div>
<div id="msg" role="status"></div>`;
  const script = `${B64}
const flow=${JSON.stringify(p.flowId)};
document.getElementById('deny').onclick=async()=>{try{const r=await post('/oauth/deny',{flow});location.assign(r.redirect)}catch(e){msg(e.message)}};
document.getElementById('allow').onclick=async(ev)=>{
  ev.target.disabled=true;msg('Waiting for your passkey…');
  try{
    const scopes=[...document.querySelectorAll('input[name=scope]:checked')].map(i=>i.value);
    if(!scopes.length)throw new Error('Choose at least one permission.');
    const o=await post('/oauth/passkey/options',{flow});
    const c=await navigator.credentials.get({publicKey:{challenge:a2b(o.challenge),rpId:o.rpId,timeout:o.timeout,userVerification:o.userVerification,allowCredentials:[]}});
    const response={id:c.id,rawId:b2a(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment||undefined,clientExtensionResults:c.getClientExtensionResults(),
      response:{clientDataJSON:b2a(c.response.clientDataJSON),authenticatorData:b2a(c.response.authenticatorData),signature:b2a(c.response.signature),userHandle:c.response.userHandle?b2a(c.response.userHandle):undefined}};
    const r=await post('/oauth/approve',{flow,scopes,response});
    msg('Signed in. Returning…');location.assign(r.redirect);
  }catch(e){msg(e.message||String(e));ev.target.disabled=false}
};`;
  return page(`Connect ${p.clientName}`, body, script);
}

export function enrollPage(p: { serviceName: string; subject: string; token: string }): Response {
  const body = `<h1>Add a passkey</h1>
<p>for <b>${esc(p.subject)}</b> on ${esc(p.serviceName)}.</p>
<p class="muted">The passkey is how you approve app connectors later. Face ID, Touch ID or a security key all work. This link works once.</p>
<p><label><span>Name for this passkey</span></label><input id="label" maxlength="60" placeholder="e.g. iPhone"></p>
<div class="row"><button id="go" class="primary">Create passkey</button></div>
<div id="msg" role="status"></div>`;
  const script = `${B64}
const t=${JSON.stringify(p.token)};
document.getElementById('go').onclick=async(ev)=>{
  ev.target.disabled=true;msg('Waiting for your passkey…');
  try{
    const o=await post('/oauth/enroll/options',{t});
    const pk={...o,challenge:a2b(o.challenge),user:{...o.user,id:a2b(o.user.id)},excludeCredentials:(o.excludeCredentials||[]).map(c=>({...c,id:a2b(c.id)}))};
    const c=await navigator.credentials.create({publicKey:pk});
    const response={id:c.id,rawId:b2a(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment||undefined,clientExtensionResults:c.getClientExtensionResults(),
      response:{clientDataJSON:b2a(c.response.clientDataJSON),attestationObject:b2a(c.response.attestationObject),transports:c.response.getTransports?c.response.getTransports():[]}};
    await post('/oauth/enroll/verify',{t,response,label:document.getElementById('label').value});
    msg('Passkey saved. You can close this window.');
  }catch(e){msg(e.message||String(e));ev.target.disabled=false}
};`;
  return page('Add a passkey', body, script);
}
