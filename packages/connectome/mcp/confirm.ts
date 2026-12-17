/**
 * The YES prompt: server-side confirmation for state-changing tools reached
 * over the internet (the Tulvin Ops connector).
 *
 * How it works (MCP multi-round-trip, protocol 2026-07-28):
 *   1. The first call returns an `input_required` result that asks the client
 *      to show the person a confirmation form, plus a sealed `requestState`
 *      naming exactly this tool call (tool, arguments, caller).
 *   2. The client shows the form and repeats the call with the person's answer
 *      in `inputResponses` and the sealed state echoed back.
 *   3. The tool runs only when the answer is "accept" with confirmed = true AND
 *      the echoed state matches this very call. A changed argument, another
 *      caller, an expired state or a forged one is refused.
 *
 * 2025-era clients: the SDK's legacy shim turns step 1 into a classic
 * `elicitation/create` request on connections that declared the capability
 * (stdio, in-memory, sessionful HTTP). The public listener is stateless, so a
 * 2025-era client there cannot be asked and every such call is refused. That
 * is the intended fail-closed behaviour: no answer means no.
 *
 * Why the state is sealed: the answer comes back in a separate request, from
 * the client. The HMAC (key held only in this process) and the fingerprint of
 * the call make sure a "yes" given to one exact call cannot be replayed for a
 * different call, a different caller, or after the window closes.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { inputRequired, inputResponse } from '@modelcontextprotocol/server';

/** Key under which the confirmation form travels in inputRequests/inputResponses. */
export const CONFIRM_KEY = 'tulvin_confirm';

/** How long a shown prompt stays answerable. */
const WINDOW_MS = 10 * 60_000;

const KEY = randomBytes(32);

export type ConfirmOutcome =
  | { kind: 'confirmed' }
  | { kind: 'refused'; reason: string }
  /** Return `result` from the tool handler: it asks the client to show the prompt. */
  | { kind: 'ask'; result: Record<string, unknown> };

interface CtxLike {
  mcpReq?: {
    /** Per-call envelope on protocol 2026-07-28 (absent on 2025-era calls). */
    envelope?: Record<string, unknown>;
    inputResponses?: unknown;
    requestState?: unknown;
  };
  http?: { authInfo?: { clientId?: string; extra?: Record<string, unknown> } };
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
}

function fingerprint(ctx: CtxLike, action: string, details: Record<string, unknown>): string {
  const auth = ctx.http?.authInfo;
  const who = `${auth?.clientId ?? ''}\0${String(auth?.extra?.subject ?? '')}`;
  return `${action}\0${who}\0${stableJson(details)}`;
}

function mac(expires: number, fp: string): string {
  return createHmac('sha256', KEY).update(`tulvin.confirm.v1\0${expires}\0${fp}`).digest('base64url');
}

function seal(fp: string, now: number): string {
  const expires = now + WINDOW_MS;
  return `v1.${expires}.${mac(expires, fp)}`;
}

function unseal(state: unknown, fp: string, now: number): 'ok' | 'missing' | 'expired' | 'mismatch' {
  if (typeof state !== 'string' || !state) return 'missing';
  const m = /^v1\.(\d+)\.([A-Za-z0-9_-]+)$/.exec(state);
  if (!m) return 'mismatch';
  const expires = Number(m[1]);
  const want = Buffer.from(mac(expires, fp));
  const got = Buffer.from(m[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'mismatch';
  return now > expires ? 'expired' : 'ok';
}

function readState(ctx: CtxLike): unknown {
  const rs = ctx.mcpReq?.requestState;
  return typeof rs === 'function' ? (rs as () => unknown)() : rs;
}

/**
 * Decide whether a state-changing call may run now.
 *
 * @param ctx      the tool handler's context (SDK v2 `ctx`)
 * @param action   a stable name for what is being confirmed, usually the tool name
 * @param prompt   the sentence the person sees
 * @param details  everything that defines this exact call (arguments); shown in
 *                 the prompt and bound into the sealed state
 */
export function confirmGate(
  ctx: unknown,
  action: string,
  prompt: string,
  details: Record<string, unknown>,
  now: number = Date.now(),
): ConfirmOutcome {
  const c = (ctx ?? {}) as CtxLike;
  const fp = fingerprint(c, action, details);
  const view = inputResponse(c.mcpReq?.inputResponses as any, CONFIRM_KEY);

  if (view.kind === 'missing') {
    // On 2026-07-28 the client says on every call whether it can show a form
    // now (claude.ai docs: read it on each tools/call). If it can't, don't ask:
    // say so plainly. 2025-era calls carry no envelope; the SDK shim handles them.
    const env = c.mcpReq?.envelope;
    if (env && typeof env === 'object') {
      const caps = env['io.modelcontextprotocol/clientCapabilities'] as { elicitation?: { form?: unknown } & Record<string, unknown> } | undefined;
      const el = caps?.elicitation;
      if (!el || (Object.keys(el).length > 0 && !el.form)) return { kind: 'refused', reason: 'this_app_cannot_show_the_confirmation_prompt_here' };
    }
    const shown = JSON.stringify(details);
    return {
      kind: 'ask',
      result: inputRequired({
        inputRequests: {
          [CONFIRM_KEY]: inputRequired.elicit({
            message: `${prompt}\n\nDetails: ${shown.length > 600 ? `${shown.slice(0, 600)}…` : shown}\n\nTick "Yes, do it" and press Accept to run it. Anything else cancels.`,
            requestedSchema: {
              type: 'object',
              properties: {
                confirmed: { type: 'boolean', title: 'Yes, do it', description: 'Run this action now', default: false },
              },
              // No `required`: claude.ai treats a required boolean unevenly; a
              // missing or false box counts as no.
            } as any,
          }),
        },
        requestState: seal(fp, now),
      }) as unknown as Record<string, unknown>,
    };
  }

  if (view.kind !== 'elicit') return { kind: 'refused', reason: 'unexpected_answer' };
  if (view.action === 'decline') return { kind: 'refused', reason: 'user_declined' };
  if (view.action === 'cancel') return { kind: 'refused', reason: 'user_cancelled' };
  if ((view.content as Record<string, unknown> | undefined)?.confirmed !== true) return { kind: 'refused', reason: 'user_declined' };

  const seal_ = unseal(readState(c), fp, now);
  if (seal_ === 'ok') return { kind: 'confirmed' };
  if (seal_ === 'expired') return { kind: 'refused', reason: 'confirmation_expired' };
  if (seal_ === 'missing') return { kind: 'refused', reason: 'confirmation_not_bound' };
  return { kind: 'refused', reason: 'confirmation_does_not_match_this_call' };
}
